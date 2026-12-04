import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { makeSwappableStore } from '../../persistence/loading-store/store-swap'
import * as index from '../../orca-profiles/profile-index-store'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { mainProcessState } from '../main-process-state'
import { swapActiveProfile } from './swap-active-profile'
import * as admission from '../../browser/sessions/browser-profile-admission'
import { pauseProfileOperations } from '../../persistence/loading-store/profile-operation-admission'
import type { ProfileStateStoreFactoryOptions } from '../../persistence/profile-state/startup/profile-state-store-factory'
import { cancelActiveProfileSwitch, readActiveProfileSwitch } from './profile-switch-budget'

const browser = vi.hoisted(() => ({ prepare: vi.fn(), restore: vi.fn(), publish: vi.fn() }))
const native = vi.hoisted(() => ({ apply: vi.fn() }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./profile-ui-windows', () => ({ getProfileUIWindows: () => [] }))
vi.mock('../main-process-state', () => ({
  mainProcessState: {
    store: null,
    activeOrcaProfile: null,
    isQuitting: false,
    isServeMode: false,
    core: {}
  }
}))
vi.mock('../../persistence/profile-state/startup/profile-state-startup-authority', () => ({
  createProfileStateStoreForStartup: (options: ProfileStateStoreFactoryOptions) => ({
    store: createSqliteTestStore(Store, options)
  })
}))
vi.mock('../cloud-startup/main-process-connector-startup', () => ({
  pauseMainProcessConnectorForProfileSwitch: async () => () => {}
}))
vi.mock('./profile-native-state', () => ({ prepareProfileNativeState: async () => native.apply }))
vi.mock('../../network/proxy-settings', () => ({ applyElectronProxySettings: async () => {} }))
vi.mock('../../browser/sessions/browser-profile-cutover', () => ({
  BrowserProfileCutover: class {
    constructor(private readonly barrier: admission.BrowserProfileOperationBarrier) {}
    prepare = browser.prepare
    restore = browser.restore
    publish = browser.publish
    recreateOutgoingWindows = false
    resume(): void {
      this.barrier.resume()
    }
  }
}))

let directory = ''
let outgoing: Store
let destination = ''
let barrier: admission.BrowserProfileOperationBarrier | undefined
const pauseBrowser = admission.pauseBrowserProfileOperations
beforeEach(() => {
  barrier = undefined
  vi.spyOn(admission, 'pauseBrowserProfileOperations').mockImplementation(() => {
    barrier = pauseBrowser()
    return barrier
  })
  directory = mkdtempSync(join(tmpdir(), 'orca-switch-budget-'))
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
  browser.prepare.mockReset().mockResolvedValue(undefined)
  browser.restore.mockReset().mockResolvedValue(undefined)
  browser.publish.mockReset()
  native.apply.mockReset()
  vi.spyOn(admission, 'hasBrowserProfileOwner').mockReturnValue(true)
})
afterEach(async () => {
  vi.restoreAllMocks()
  barrier?.resume()
  pauseProfileOperations().resume()
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

it('cancels before commit through the existing rollback and preserves outgoing ownership', async () => {
  const cancellation = new AbortController()
  browser.prepare.mockImplementation(async () => cancellation.abort())
  await expect(swapActiveProfile(destination, { signal: cancellation.signal })).rejects.toThrow(
    'orca_profile_switch_canceled'
  )
  expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
  expect(mainProcessState.activeOrcaProfile?.profile.id).toBe('local-default')
  expect(browser.restore).toHaveBeenCalledOnce()
  expect(admission.browserProfileOperationsAllowed()).toBe(true)
  outgoing.updateUI({ activeView: 'settings' })
  await outgoing.flushPendingOrThrowAsync()
  expect(outgoing.hasUnpersistedChanges()).toBe(false)
})

it('does not roll back when cancellation races the committed disk owner', async () => {
  const cancellation = new AbortController()
  let observed: { canCancel: boolean; phase: string } | null = null
  let cancelAccepted: boolean | undefined
  native.apply.mockImplementation(() => {
    observed = readActiveProfileSwitch()
    cancelAccepted = cancelActiveProfileSwitch(destination)
    cancellation.abort()
  })
  await swapActiveProfile(destination, { signal: cancellation.signal })
  expect(observed).toMatchObject({ canCancel: false, phase: 'opening' })
  expect(cancelAccepted).toBe(false)
  expect(index.getOrcaProfileListState(directory).activeProfileId).toBe(destination)
  expect(mainProcessState.activeOrcaProfile?.profile.id).toBe(destination)
  expect(browser.restore).not.toHaveBeenCalled()
  expect(admission.browserProfileOperationsAllowed()).toBe(true)
})

it('expires one switch budget across sequential stages rather than restarting each deadline', async () => {
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  browser.prepare.mockImplementation(async () => {
    now += 30_001
  })
  await expect(
    swapActiveProfile(destination, {
      onBeforeSwap: () => {
        now += 30_001
      }
    })
  ).rejects.toThrow('orca_browser_profile_rollback_failed_restart_required')
  expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
  expect(admission.browserProfileOperationsAllowed()).toBe(false)
})
