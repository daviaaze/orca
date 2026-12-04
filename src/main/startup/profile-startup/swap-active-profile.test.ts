import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProfileStoreExclusion from './profile-store-exclusion'
import { readActiveProfileSwitch } from './profile-switch-budget'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { ProfileStateStoreFactoryOptions } from '../../persistence/profile-state/startup/profile-state-store-factory'
import { Store } from '../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  makeRepo
} from '../../persistence/persistence-test-harness'
import { makeSwappableStore } from '../../persistence/loading-store/store-swap'
import * as index from '../../orca-profiles/profile-index-store'
import {
  initOrcaProfilePaths,
  getOrcaProfileIndexPath,
  getOrcaProfileDataFile
} from '../../orca-profiles/profile-storage-paths'
import {
  setMigrationUnsupportedPty,
  clearMigrationUnsupportedPty,
  getMigrationUnsupportedPtySnapshot
} from '../../agent-hooks/observations/migration-unsupported-pty-state'
import { mainProcessState } from '../main-process-state'
import { swapActiveProfile } from './swap-active-profile'
import * as profileOperations from '../../persistence/loading-store/profile-operation-admission'
import * as browserOperations from '../../browser/sessions/browser-profile-admission'
import * as projectState from '../../orca-profiles/project-transfer/profile-project-domain-state'
import { transferOrcaProfileProject } from '../../orca-profiles/project-transfer/profile-project-transfer'
import { readPendingProfileProjectMoveIntents } from '../../orca-profiles/project-transfer/profile-project-move-record'
import { runExclusiveProfileStoreOperation } from './profile-store-exclusion'
import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'
import {
  resetManagedPolicyStateForTests,
  setManagedPolicyStateForTests
} from '../../orca-profiles/managed-policy/managed-policy-state'
const pauseBrowserProfileOperations = browserOperations.pauseBrowserProfileOperations
const browserLifecycle = vi.hoisted(() => ({
  prepare: vi.fn<() => Promise<void>>(),
  restore: vi.fn<() => Promise<void>>(),
  publish: vi.fn<() => void>(),
  recreate: true
}))
const nativeState = vi.hoisted(() => ({ apply: vi.fn<() => void>() }))
vi.mock('../../browser/sessions/browser-profile-cutover', () => ({
  BrowserProfileCutover: class {
    constructor(private readonly admission: { resume: () => void }) {}
    prepare = browserLifecycle.prepare
    restore = browserLifecycle.restore
    restoreContext = async (): Promise<void> => {}
    get outgoingContextReady(): boolean {
      return true
    }
    publish = browserLifecycle.publish
    get recreateOutgoingWindows(): boolean {
      return browserLifecycle.recreate
    }
    resume(): void {
      this.admission.resume()
    }
  }
}))
const connector = vi.hoisted(() => ({ resume: vi.fn() }))
const recoveryReleases = vi.hoisted(() => new Set<() => void>())
vi.mock('./profile-store-exclusion', async (importOriginal) => {
  const actual = await importOriginal<typeof ProfileStoreExclusion>()
  return {
    ...actual,
    holdProfileStoreRecovery: (owner: ProfileStoreExclusion.ProfileStoreRecoveryOwner) => {
      const release = actual.holdProfileStoreRecovery(owner)
      recoveryReleases.add(release)
      return release
    }
  }
})
const profileWindow = vi.hoisted(() => ({ visible: false, send: vi.fn(), reload: vi.fn() }))
const persistenceFailure = vi.hoisted(() => vi.fn())
vi.mock('./profile-state-write-failure', () => ({
  reportProfileStateWriteFailure: persistenceFailure
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () =>
      profileWindow.visible
        ? [
            {
              webContents: {
                id: 7,
                isDestroyed: () => false,
                send: profileWindow.send,
                reload: profileWindow.reload,
                once: vi.fn()
              }
            }
          ]
        : []
  }
}))
vi.mock('./profile-ui-windows', () => ({
  getProfileUIWindows: () =>
    profileWindow.visible
      ? [
          {
            webContents: {
              isDestroyed: () => false,
              send: profileWindow.send,
              reload: profileWindow.reload,
              once: vi.fn()
            }
          }
        ]
      : []
}))
vi.mock('../main-process-state', () => ({
  mainProcessState: {
    store: null,
    activeOrcaProfile: null,
    isServeMode: false,
    isQuitting: false,
    core: {}
  }
}))
vi.mock('../../persistence/profile-state/startup/profile-state-startup-authority', () => ({
  createProfileStateStoreForStartup: (
    options: ProfileStateStoreFactoryOptions & {
      onPersistenceFailure?: (error: Error) => void
    }
  ) => {
    const store = createSqliteTestStore(Store, options)
    const abort = store.abortProfileWritesAsync.bind(store)
    vi.spyOn(store, 'abortProfileWritesAsync').mockImplementation(async () => {
      options.onPersistenceFailure?.(new Error('Profile state writer was aborted'))
      await abort()
    })
    return { store }
  }
}))
vi.mock('../cloud-startup/main-process-connector-startup', () => ({
  pauseMainProcessConnectorForProfileSwitch: async () => connector.resume
}))
vi.mock('./profile-native-state', () => ({
  prepareProfileNativeState: async () => nativeState.apply
}))
vi.mock('../../network/proxy-settings', () => ({ applyElectronProxySettings: async () => {} }))

let directory = ''
let outgoing: Store
let browserFence: browserOperations.BrowserProfileOperationBarrier | undefined
let destination = ''

function initializeFixture(): void {
  setManagedPolicyStateForTests({ status: 'none' })
  browserLifecycle.prepare.mockReset().mockResolvedValue()
  browserLifecycle.restore.mockReset().mockResolvedValue()
  browserLifecycle.publish.mockReset()
  browserLifecycle.recreate = true
  nativeState.apply.mockReset()
  browserFence = undefined
  vi.spyOn(browserOperations, 'pauseBrowserProfileOperations').mockImplementation(() => {
    browserFence = pauseBrowserProfileOperations()
    return browserFence
  })
  connector.resume.mockReset()
  persistenceFailure.mockReset()
  profileWindow.visible = false
  profileWindow.send.mockReset()
  profileWindow.reload.mockReset()
  mainProcessState.isQuitting = false
  directory = mkdtempSync(join(tmpdir(), 'orca-profile-swap-'))
  installFakeAppEnvironment({ getPath: () => directory })
  initOrcaProfilePaths()
  const active = index.ensureActiveOrcaProfile(directory)
  outgoing = createSqliteTestStore(Store, {
    profileId: active.profile.id,
    dataFile: active.dataFile
  })
  mainProcessState.store = makeSwappableStore(outgoing)
  mainProcessState.activeOrcaProfile = active
  destination = index.createLocalOrcaProfile({ name: 'B' }, directory).profile.id
}

beforeAll(async () => {
  initializeFixture()
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

beforeEach(initializeFixture)

afterEach(async () => {
  vi.restoreAllMocks()
  resetManagedPolicyStateForTests()
  browserFence?.resume()
  profileOperations.pauseProfileOperations().resume()
  await closeTestStores()
  // Production recovery seals survive until exit; closed fixture stores model independent processes.
  for (const release of recoveryReleases) {
    release()
  }
  recoveryReleases.clear()
  clearMigrationUnsupportedPty('failed-destination')
  rmSync(directory, { recursive: true, force: true })
})

describe('profile swap persistence cutover', () => {
  it('aborts a failed final flush before committing the index and keeps outgoing writes durable', async () => {
    const original = outgoing.flushPendingOrThrowAsync.bind(outgoing)
    let flushes = 0
    vi.spyOn(outgoing, 'flushPendingOrThrowAsync').mockImplementation(async (...args) => {
      flushes++
      if (flushes === 2) {
        expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
        throw new Error('forced outgoing flush failure')
      }
      await original(...args)
    })
    await expect(
      swapActiveProfile(destination, {
        onBeforeSwap: () => {
          outgoing.updateUI({ activeView: 'settings' })
        }
      })
    ).rejects.toThrow('forced outgoing flush failure')
    expect(persistenceFailure).not.toHaveBeenCalled()
    expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
    expect(mainProcessState.store?.getProfileStorageDirectory()).toBe(
      join(directory, 'profiles', 'local-default')
    )
    expect(mainProcessState.activeOrcaProfile?.profile.id).toBe('local-default')
    outgoing.updateUI({ activeView: 'terminal' })
    await original()
    const reopened = createSqliteTestStore(Store, {
      profileId: 'local-default',
      dataFile: getOrcaProfileDataFile('local-default', directory)
    })
    expect(reopened.getUI().activeView).toBe('terminal')
    await reopened.freezeWritesAsync()
  })

  it('keeps outgoing global persistence bindings when the index commit fails', async () => {
    vi.spyOn(index, 'setActiveOrcaProfile').mockImplementation(() => {
      throw new Error('index commit refused')
    })
    await expect(swapActiveProfile(destination)).rejects.toThrow('index commit refused')
    setMigrationUnsupportedPty({
      ptyId: 'failed-destination',
      reason: 'legacy-numeric-pane-key',
      source: 'local',
      updatedAt: 1
    })
    await outgoing.flushPendingOrThrowAsync()
    const saved: { migrationUnsupportedPtyEntries: { ptyId: string }[] } = JSON.parse(
      outgoing.prepareProfileStateExport().json
    )
    expect(saved.migrationUnsupportedPtyEntries.map((entry) => entry.ptyId)).toContain(
      'failed-destination'
    )
    expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
    expect(mainProcessState.store?.getProfileStorageDirectory()).toBe(
      join(directory, 'profiles', 'local-default')
    )
  })

  it('refuses cutover when a mutation arrives after the maintenance snapshot', async () => {
    const begin = outgoing.beginProfileMaintenance.bind(outgoing)
    vi.spyOn(outgoing, 'beginProfileMaintenance').mockImplementation(async (...args) => {
      const maintenance = await begin(...args)
      setMigrationUnsupportedPty({
        ptyId: 'failed-destination',
        reason: 'legacy-numeric-pane-key',
        source: 'local',
        updatedAt: 9
      })
      return maintenance
    })
    await expect(swapActiveProfile(destination)).rejects.toThrow(
      'orca_profile_changed_during_cutover'
    )
    expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
    await outgoing.flushPendingOrThrowAsync()
    const saved = JSON.parse(outgoing.prepareProfileStateExport().json)
    expect(saved.migrationUnsupportedPtyEntries).toContainEqual(
      expect.objectContaining({ ptyId: 'failed-destination', updatedAt: 9 })
    )
  })

  it('resumes durable outgoing writes when a quit started during maintenance is vetoed', async () => {
    const begin = outgoing.beginProfileMaintenance.bind(outgoing)
    vi.spyOn(outgoing, 'beginProfileMaintenance').mockImplementation(async (...args) => {
      const maintenance = await begin(...args)
      mainProcessState.isQuitting = true
      return maintenance
    })
    await expect(swapActiveProfile(destination)).rejects.toThrow('orca_profile_switch_quitting')
    expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
    mainProcessState.isQuitting = false
    outgoing.updateUI({ activeView: 'settings' })
    await outgoing.flushPendingOrThrowAsync()
    const reopened = createSqliteTestStore(Store, {
      profileId: 'local-default',
      dataFile: getOrcaProfileDataFile('local-default', directory)
    })
    expect(reopened.getUI().activeView).toBe('settings')
    await reopened.freezeWritesAsync()
  })

  it('drains an admitted asynchronous mutation into A before publishing B', async () => {
    const live = mainProcessState.store!
    const { promise: ready, resolve: finish } = Promise.withResolvers<void>()
    const mutation = profileOperations.runProfileOperation(async () => {
      await ready
      live.updateUI({ activeView: 'settings' })
    })
    const pause = profileOperations.pauseProfileOperations
    vi.spyOn(profileOperations, 'pauseProfileOperations').mockImplementation(() => {
      const barrier = pause()
      finish()
      return barrier
    })
    await swapActiveProfile(destination)
    finish()
    await mutation
    const reopened = createSqliteTestStore(Store, {
      profileId: 'local-default',
      dataFile: getOrcaProfileDataFile('local-default', directory)
    })
    expect(reopened.getUI().activeView).toBe('settings')
    expect(live.getUI().activeView).not.toBe('settings')
    await reopened.freezeWritesAsync()
  })

  it('replaces pane identity registries instead of persisting the outgoing profile into the destination', async () => {
    setMigrationUnsupportedPty({
      ptyId: 'failed-destination',
      reason: 'legacy-numeric-pane-key',
      source: 'local',
      updatedAt: 3
    })
    await expect(swapActiveProfile(destination)).resolves.toBeUndefined()
    expect(getMigrationUnsupportedPtySnapshot()).toEqual([])
    setMigrationUnsupportedPty({
      ptyId: 'only-b',
      reason: 'legacy-numeric-pane-key',
      source: 'local',
      updatedAt: 4
    })
    try {
      const saved = JSON.parse(mainProcessState.store!.prepareProfileStateExport().json)
      expect(
        saved.migrationUnsupportedPtyEntries.map((entry: { ptyId: string }) => entry.ptyId)
      ).toEqual(['only-b'])
    } finally {
      clearMigrationUnsupportedPty('only-b')
    }
  })
})

describe('interrupted project move recovery before profile cutover', () => {
  const repo = makeRepo({ id: 'transferred-repo', path: '/tmp/orca-interrupted-transfer' })

  async function seedProfile(profileId: string, includeRepo = false): Promise<void> {
    const store = createSqliteTestStore(Store, {
      profileId,
      dataFile: getOrcaProfileDataFile(profileId, directory)
    })
    if (includeRepo) {
      store.addRepo(repo)
    }
    await store.flushPendingOrThrowAsync()
    await store.freezeWritesAsync()
  }

  function interruptMove(sourceProfileId: string, targetProfileId: string): void {
    const write = projectState.writeProfileProjectDomainChanges
    const failure = vi
      .spyOn(projectState, 'writeProfileProjectDomainChanges')
      .mockImplementation((profileId, userDataPath, changes) => {
        if (profileId === sourceProfileId) {
          throw new Error('interrupted source commit')
        }
        write(profileId, userDataPath, changes)
      })
    try {
      expect(() =>
        transferOrcaProfileProject(
          { sourceProfileId, targetProfileId, repoId: repo.id, mode: 'move' },
          directory
        )
      ).toThrow('interrupted source commit')
    } finally {
      failure.mockRestore()
    }
  }

  it('recovers a failed transfer queued before switching and opens the recovered destination state', async () => {
    const target = index.createLocalOrcaProfile({ name: 'C' }, directory).profile.id
    await seedProfile(destination, true)
    await seedProfile(target)
    await outgoing.flushPendingOrThrowAsync()
    const outgoingBefore = projectState.readProfileProjectTransferState('local-default', directory)
    const { promise: interrupted, resolve: reachedFailure } = Promise.withResolvers<void>()
    const { promise: released, resolve: release } = Promise.withResolvers<void>()
    const transfer = runExclusiveProfileStoreOperation(async () => {
      interruptMove(destination, target)
      reachedFailure()
      await released
      throw new Error('transfer interrupted')
    })
    await interrupted
    const switching = swapActiveProfile(destination)
    release()
    await expect(transfer).rejects.toThrow('transfer interrupted')
    await switching

    expect(readPendingProfileProjectMoveIntents(directory)).toEqual([])
    expect(mainProcessState.store!.getRepos()).toEqual([])
    expect(projectState.readProfileProjectTransferState(target, directory).state.repos).toEqual([
      expect.objectContaining({ id: repo.id })
    ])
    expect(
      projectState.readProfileProjectTransferState(destination, directory).state.repos
    ).toEqual([])
    expect(index.getOrcaProfileListState(directory).activeProfileId).toBe(destination)
    expect(projectState.readProfileProjectTransferState('local-default', directory).state).toEqual(
      outgoingBefore.state
    )
    mainProcessState.store!.updateUI({ activeView: 'settings' })
    await mainProcessState.store!.flushPendingOrThrowAsync()
    expect(
      projectState.readProfileProjectTransferState(destination, directory).state.repos
    ).toEqual([])
  })

  it('refuses recovery that would rewrite the outgoing live source without flushing or changing ownership', async () => {
    outgoing.addRepo(repo)
    await outgoing.flushPendingOrThrowAsync()
    await seedProfile(destination)
    interruptMove('local-default', destination)
    const journals = readPendingProfileProjectMoveIntents(directory)
    const sourceBefore = projectState.readProfileProjectTransferState('local-default', directory)
    const targetBefore = projectState.readProfileProjectTransferState(destination, directory)
    const indexBefore = readFileSync(getOrcaProfileIndexPath(directory), 'utf8')
    outgoing.updateUI({ sidebarWidth: 374 })

    await expect(swapActiveProfile(destination)).rejects.toThrow(
      'profile_move_recovery_requires_source_maintenance'
    )

    expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
    expect(mainProcessState.activeOrcaProfile?.profile.id).toBe('local-default')
    expect(readFileSync(getOrcaProfileIndexPath(directory), 'utf8')).toBe(indexBefore)
    expect(projectState.readProfileProjectTransferState('local-default', directory)).toEqual(
      sourceBefore
    )
    expect(projectState.readProfileProjectTransferState(destination, directory)).toEqual(
      targetBefore
    )
    expect(readPendingProfileProjectMoveIntents(directory)).toEqual(journals)
    await outgoing.flushPendingOrThrowAsync()
    expect(
      projectState.readProfileProjectTransferState('local-default', directory).state
    ).toMatchObject({
      repos: [expect.objectContaining({ id: repo.id })],
      ui: { sidebarWidth: 374 }
    })
  })

  it.each([1, 2])(
    'preserves the journal and both profiles when the incoming source has %i independent revision(s)',
    async (writes) => {
      const target = index.createLocalOrcaProfile({ name: 'C' }, directory).profile.id
      await seedProfile(destination, true)
      await seedProfile(target)
      interruptMove(destination, target)
      const journals = readPendingProfileProjectMoveIntents(directory)
      const changed = createSqliteTestStore(Store, {
        profileId: destination,
        dataFile: getOrcaProfileDataFile(destination, directory)
      })
      for (let i = 0; i < writes; i++) {
        changed.updateUI({ sidebarWidth: 320 + i })
        await changed.flushPendingOrThrowAsync()
      }
      await changed.freezeWritesAsync()
      const sourceBefore = projectState.readProfileProjectTransferState(destination, directory)
      expect(journals[0]?.version).toBe(2)
      if (journals[0]?.version !== 2) {
        throw new Error('Expected a domain move intent')
      }
      expect(sourceBefore.revision).toBe(journals[0].source.expectedRevision + writes)
      const targetBefore = projectState.readProfileProjectTransferState(target, directory)
      await outgoing.flushPendingOrThrowAsync()
      const outgoingBefore = projectState.readProfileProjectTransferState(
        'local-default',
        directory
      )
      const indexBefore = readFileSync(getOrcaProfileIndexPath(directory), 'utf8')

      await expect(swapActiveProfile(destination)).rejects.toThrow(
        'conflicts with a source profile write'
      )

      expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
      expect(mainProcessState.activeOrcaProfile?.profile.id).toBe('local-default')
      expect(readFileSync(getOrcaProfileIndexPath(directory), 'utf8')).toBe(indexBefore)
      expect(projectState.readProfileProjectTransferState(destination, directory)).toEqual(
        sourceBefore
      )
      expect(projectState.readProfileProjectTransferState(target, directory)).toEqual(targetBefore)
      expect(projectState.readProfileProjectTransferState('local-default', directory)).toEqual(
        outgoingBefore
      )
      expect(readPendingProfileProjectMoveIntents(directory)).toEqual(journals)
    }
  )

  it('refuses recovery through an incoming target while its source store is still retiring', async () => {
    const target = index.createLocalOrcaProfile({ name: 'C' }, directory).profile.id
    outgoing.addRepo(repo)
    await outgoing.flushPendingOrThrowAsync()
    await seedProfile(target)
    const freeze = outgoing.freezeWritesAsync.bind(outgoing)
    const { promise: retirement, resolve: finishRetirement } = Promise.withResolvers<void>()
    let retired: Promise<void> | undefined
    vi.spyOn(outgoing, 'freezeWritesAsync').mockImplementation(() => {
      retired ??= retirement.then(freeze)
      return retired
    })
    try {
      await swapActiveProfile(destination)
      interruptMove('local-default', target)
      const journals = readPendingProfileProjectMoveIntents(directory)
      const sourceBefore = projectState.readProfileProjectTransferState('local-default', directory)
      const targetBefore = projectState.readProfileProjectTransferState(target, directory)
      const activeBefore = projectState.readProfileProjectTransferState(destination, directory)

      await expect(swapActiveProfile(target)).rejects.toThrow(
        'profile_move_recovery_requires_source_maintenance'
      )

      expect(index.getOrcaProfileListState(directory).activeProfileId).toBe(destination)
      expect(mainProcessState.activeOrcaProfile?.profile.id).toBe(destination)
      expect(projectState.readProfileProjectTransferState('local-default', directory)).toEqual(
        sourceBefore
      )
      expect(projectState.readProfileProjectTransferState(target, directory)).toEqual(targetBefore)
      expect(projectState.readProfileProjectTransferState(destination, directory)).toEqual(
        activeBefore
      )
      expect(readPendingProfileProjectMoveIntents(directory)).toEqual(journals)
    } finally {
      finishRetirement()
      await retired
    }
  })
})

it('reloads every window onto the committed profile even when connector resumption throws', async () => {
  connector.resume.mockImplementation(() => {
    profileWindow.visible = true
    throw new Error('connector resume failed after commit')
  })
  await expect(swapActiveProfile(destination)).resolves.toBeUndefined()
  expect(index.getOrcaProfileListState(directory).activeProfileId).toBe(destination)
  expect(mainProcessState.store?.getProfileId()).toBe(destination)
  expect(profileWindow.send).toHaveBeenCalledWith('orcaProfiles:switched', true)
})

it('refuses a retry without reopening admission after browser rollback was fenced', async () => {
  const browser = pauseBrowserProfileOperations()
  const operations = profileOperations.pauseProfileOperations()
  try {
    await expect(swapActiveProfile(destination)).rejects.toThrow(
      'orca_browser_profile_switch_pending'
    )
    expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
    expect(() =>
      profileOperations.runProfileOperation(() => outgoing.updateUI({ activeView: 'settings' }))
    ).toThrow('orca_profile_switch_pending')
  } finally {
    operations.resume()
    browser.resume()
  }
})

it('keeps an unconfirmed browser teardown fenced while unrelated durable A operations recover', async () => {
  vi.spyOn(browserOperations, 'hasBrowserProfileOwner').mockReturnValue(true)
  browserLifecycle.prepare.mockRejectedValue(new Error('outgoing browser teardown unconfirmed'))
  browserLifecycle.restore.mockRejectedValue(
    new Error('orca_browser_profile_rollback_drain_failed')
  )
  connector.resume.mockImplementation(() => {
    profileWindow.visible = true
  })
  await expect(swapActiveProfile(destination)).rejects.toThrow(
    'orca_browser_profile_rollback_failed_restart_required'
  )
  expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
  expect(persistenceFailure).not.toHaveBeenCalled()
  profileOperations.runProfileOperation(() => outgoing.updateUI({ activeView: 'settings' }))
  await outgoing.flushPendingOrThrowAsync()
  expect(outgoing.getUI().activeView).toBe('settings')
  expect(() => profileOperations.runProfileOperation(() => 'browser access', 'browser')).toThrow(
    'orca_browser_profile_switch_pending'
  )
  expect(connector.resume).toHaveBeenCalledOnce()
  expect(profileWindow.reload).not.toHaveBeenCalled()
})

it('reopens a successfully published browser even when later native effects fail', async () => {
  vi.spyOn(browserOperations, 'hasBrowserProfileOwner').mockReturnValue(true)
  nativeState.apply.mockImplementation(() => {
    throw new Error('native state application failed after browser publication')
  })
  await expect(swapActiveProfile(destination)).resolves.toBeUndefined()
  expect(browserLifecycle.publish).toHaveBeenCalledOnce()
  expect(mainProcessState.store?.getProfileId()).toBe(destination)
  expect(browserOperations.runBrowserProfileOperation(() => 'B usable')).toBe('B usable')
  expect(connector.resume).toHaveBeenCalledOnce()
})

it('does not destroy or reload A when its guest state refuses teardown before it starts', async () => {
  vi.spyOn(browserOperations, 'hasBrowserProfileOwner').mockReturnValue(true)
  browserLifecycle.prepare.mockRejectedValue(
    new Error('orca_browser_profile_switch_protected_state')
  )
  browserLifecycle.recreate = false
  connector.resume.mockImplementation(() => {
    profileWindow.visible = true
  })
  await expect(swapActiveProfile(destination)).rejects.toThrow(
    'orca_browser_profile_switch_protected_state'
  )
  expect(profileWindow.reload).not.toHaveBeenCalled()
  expect(browserOperations.runBrowserProfileOperation(() => 'A usable')).toBe('A usable')
  expect(mainProcessState.store?.getProfileId()).toBe('local-default')
})

it('does not resume any profile consumer when the published index no longer matches its active store', async () => {
  vi.spyOn(browserOperations, 'hasBrowserProfileOwner').mockReturnValue(true)
  const publish = index.setActiveOrcaProfile
  vi.spyOn(index, 'setActiveOrcaProfile').mockImplementation((profileId, userDataPath) => {
    publish(profileId, userDataPath)
    throw new Error('index publication completed before the publisher failed')
  })
  await expect(swapActiveProfile(destination)).rejects.toThrow('orca_profile_rollback_failed')
  expect(readActiveProfileSwitch()).toMatchObject({ phase: 'recovery', canCancel: false })
  expect(JSON.parse(readFileSync(getOrcaProfileIndexPath(directory), 'utf8')).activeProfileId).toBe(
    destination
  )
  expect(mainProcessState.store?.getProfileId()).toBe('local-default')
  expect(() => profileOperations.runProfileOperation(() => 'unsafe store access')).toThrow(
    'orca_profile_switch_pending'
  )
  expect(connector.resume).not.toHaveBeenCalled()
})

it('requires the actual published index, not a readable backup, before reopening A', async () => {
  vi.spyOn(browserOperations, 'hasBrowserProfileOwner').mockReturnValue(true)
  const path = getOrcaProfileIndexPath(directory)
  writeFileSync(`${path}.bak`, JSON.stringify(mainProcessState.activeOrcaProfile!.index))
  const flush = outgoing.flushPendingOrThrowAsync.bind(outgoing)
  let flushes = 0
  vi.spyOn(outgoing, 'flushPendingOrThrowAsync').mockImplementation(async (...args) => {
    if (++flushes === 2) {
      writeFileSync(path, '{incomplete')
      throw new Error('outgoing final flush refused')
    }
    await flush(...args)
  })
  await expect(swapActiveProfile(destination)).rejects.toThrow('orca_profile_rollback_failed')
  expect(readActiveProfileSwitch()).toMatchObject({ phase: 'recovery', canCancel: false })
  expect(readFileSync(path, 'utf8')).toBe('{incomplete')
  expect(mainProcessState.store?.getProfileId()).toBe('local-default')
  expect(() => profileOperations.runProfileOperation(() => 'unsafe store access')).toThrow(
    'orca_profile_switch_pending'
  )
  expect(connector.resume).not.toHaveBeenCalled()
})

it.each(['missing', 'local', 'cloud-linked-without-identity'])(
  'refuses an ineligible managed switch target without changing durable ownership: %s',
  async (kind) => {
    const current = index.loadOrCreateProfileIndex(directory)
    if (kind === 'cloud-linked-without-identity') {
      const profiles: OrcaProfileSummary[] = current.profiles.map((profile) =>
        profile.id === destination ? { ...profile, kind: 'cloud-linked' } : profile
      )
      index.writeProfileIndex(getOrcaProfileIndexPath(directory), { ...current, profiles })
    }
    setManagedPolicyStateForTests({
      status: 'active',
      policy: { requireSignIn: true, offlineGraceHours: 72, source: 'dev-override' }
    })
    const indexPath = getOrcaProfileIndexPath(directory)
    const before = readFileSync(indexPath, 'utf8')

    await expect(
      swapActiveProfile(kind === 'missing' ? 'missing-profile' : destination)
    ).rejects.toThrow('local_profile_disabled_by_managed_policy')

    expect(readFileSync(indexPath, 'utf8')).toBe(before)
    expect(mainProcessState.activeOrcaProfile?.profile.id).toBe(current.activeProfileId)
  }
)
