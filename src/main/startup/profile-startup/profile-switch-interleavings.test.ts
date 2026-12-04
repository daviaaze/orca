import { expect, it, vi } from 'vitest'
import {
  browser,
  connector,
  createdStores,
  destination,
  directory,
  outgoing
} from './profile-switch-test-fixture'
import { swapActiveProfile } from './swap-active-profile'
import { cancelActiveProfileSwitch, readActiveProfileSwitch } from './profile-switch-budget'
import * as index from '../../orca-profiles/profile-index-store'
import * as admission from '../../browser/sessions/browser-profile-admission'
import { mainProcessState } from '../main-process-state'
import { readProfileBrowserRestartRequired } from './profile-switch-health'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { makeRepo } from '../../persistence/persistence-test-harness'
import { deleteOrcaProfile } from '../../orca-profiles/profile-deletion'
import { transferOrcaProfileProject } from '../../orca-profiles/project-transfer/profile-project-transfer'
import { readPendingProfileProjectMoveIntents } from '../../orca-profiles/project-transfer/profile-project-move-record'
import {
  runExclusiveProfileStoreOperation,
  settleProfileStoreOperationsBeforeQuit
} from './profile-store-exclusion'

it('publishes browser restart state after ownership commits but browser publication fails', async () => {
  expect(readProfileBrowserRestartRequired()).toBe(false)
  browser.publish.mockImplementation(() => {
    throw new Error('publication failed')
  })
  await swapActiveProfile(destination)
  expect(mainProcessState.activeOrcaProfile?.profile.id).toBe(destination)
  expect(index.getOrcaProfileListState(directory).activeProfileId).toBe(destination)
  expect(admission.browserProfileOperationsAllowed()).toBe(false)
  expect(readProfileBrowserRestartRequired()).toBe(true)
})

it('keeps cancellation pending until a delayed connector pause returns and its hold is resumed', async () => {
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const cancellation = new AbortController()
  connector.pause.mockImplementation(async () => {
    entered.resolve()
    await gate.promise
    return connector.resume
  })
  const operation = swapActiveProfile(destination, { signal: cancellation.signal })
  let settled = false
  void operation.then(
    () => {
      settled = true
    },
    () => {
      settled = true
    }
  )
  try {
    await entered.promise
    cancellation.abort()
    await nextTurn()
    expect(settled).toBe(false)
    expect(readActiveProfileSwitch()).toMatchObject({ phase: 'canceling', canCancel: false })
    expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
    gate.resolve()
    await expect(operation).rejects.toThrow('orca_profile_switch_canceled')
    expect(connector.resume).toHaveBeenCalledOnce()
    expect(createdStores[0]?.abortProfileWritesAsync).toHaveBeenCalledOnce()
    outgoing.updateUI({ activeView: 'settings' })
    await outgoing.flushPendingOrThrowAsync()
    expect(outgoing.hasUnpersistedChanges()).toBe(false)
  } finally {
    gate.resolve()
    await operation.catch(() => undefined)
  }
})

it.each(['cancel', 'deadline'])(
  'owns real maintenance acquired on the %s completion edge',
  async (interruption) => {
    const entered = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const cancellation = new AbortController()
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const acquire = outgoing.beginProfileMaintenance.bind(outgoing)
    let resumeForCleanup: (() => Promise<void>) | undefined
    let resumed = 0
    vi.spyOn(outgoing, 'beginProfileMaintenance').mockImplementation(async () => {
      const handle = await acquire()
      resumeForCleanup = () => handle.resume()
      entered.resolve()
      await gate.promise
      return {
        ...handle,
        resume: async () => {
          resumed++
          await handle.resume()
        }
      }
    })
    const operation = swapActiveProfile(destination, { signal: cancellation.signal })
    let settled = false
    void operation.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      }
    )
    try {
      await entered.promise
      if (interruption === 'cancel') {
        cancellation.abort()
      } else {
        now += 60_001
      }
      await nextTurn()
      expect(settled).toBe(false)
      if (interruption === 'cancel') {
        expect(readActiveProfileSwitch()).toMatchObject({ phase: 'canceling', canCancel: false })
      }
      expect(admission.browserProfileOperationsAllowed()).toBe(false)
      gate.resolve()
      await expect(operation).rejects.toThrow(
        interruption === 'cancel'
          ? 'orca_profile_switch_canceled'
          : 'orca_profile_persistence_timeout'
      )
      expect(resumed).toBe(1)
      expect(admission.browserProfileOperationsAllowed()).toBe(true)
      outgoing.updateUI({ activeView: 'settings' })
      await outgoing.flushPendingOrThrowAsync()
      expect(outgoing.hasUnpersistedChanges()).toBe(false)
    } finally {
      gate.resolve()
      await operation.catch(() => undefined)
      if (resumed === 0) {
        await resumeForCleanup?.()
      }
    }
  }
)

it('restores a handle acquired on deadline completion instead of losing its cleanup', async () => {
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  connector.pause.mockImplementation(async () => {
    now += 60_001
    return connector.resume
  })
  await expect(swapActiveProfile(destination)).rejects.toThrow('orca_profile_persistence_timeout')
  expect(connector.resume).toHaveBeenCalledOnce()
  expect(createdStores[0]?.abortProfileWritesAsync).toHaveBeenCalledOnce()
  expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
  outgoing.updateUI({ activeView: 'settings' })
  await outgoing.flushPendingOrThrowAsync()
  expect(outgoing.hasUnpersistedChanges()).toBe(false)
})

it('reopens admission if canceled after pausing it but before browser cutover construction', async () => {
  const cancellation = new AbortController()
  const paused = vi.mocked(admission.pauseBrowserProfileOperations).getMockImplementation()
  if (!paused) {
    throw new Error('fixture did not install the browser admission spy')
  }
  vi.mocked(admission.pauseBrowserProfileOperations).mockImplementation(() => {
    const barrier = paused()
    cancellation.abort()
    return barrier
  })
  await expect(swapActiveProfile(destination, { signal: cancellation.signal })).rejects.toThrow(
    'orca_profile_switch_canceled'
  )
  expect(admission.browserProfileOperationsAllowed()).toBe(true)
  expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
  outgoing.updateUI({ activeView: 'settings' })
  await outgoing.flushPendingOrThrowAsync()
})

it('joins delayed browser preparation before restoring A and reopening its admission', async () => {
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const cancellation = new AbortController()
  let proxyOwner = 'A'
  browser.prepare.mockImplementation(async () => {
    browser.contextReady = false
    entered.resolve()
    await gate.promise
    proxyOwner = 'B'
  })
  browser.restoreContext.mockImplementation(async () => {
    proxyOwner = 'A'
    browser.contextReady = true
  })
  browser.restore.mockImplementation(async () => {
    proxyOwner = 'A'
    browser.contextReady = true
  })
  const operation = swapActiveProfile(destination, { signal: cancellation.signal })
  let settled = false
  void operation.then(
    () => {
      settled = true
    },
    () => {
      settled = true
    }
  )
  try {
    await entered.promise
    cancellation.abort()
    await nextTurn()
    expect(settled).toBe(false)
    expect(admission.browserProfileOperationsAllowed()).toBe(false)
    gate.resolve()
    await expect(operation).rejects.toThrow('orca_profile_switch_canceled')
    expect(proxyOwner).toBe('A')
    expect(admission.browserProfileOperationsAllowed()).toBe(true)
    expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
  } finally {
    gate.resolve()
    await operation.catch(() => undefined)
    await nextTurn()
  }
})

it('refuses an old cancel token when a subsequent switch targets the same destination', async () => {
  const firstEntered = Promise.withResolvers<void>()
  const firstGate = Promise.withResolvers<void>()
  const secondEntered = Promise.withResolvers<void>()
  const secondGate = Promise.withResolvers<void>()
  const firstCancellation = new AbortController()
  const secondCancellation = new AbortController()
  browser.prepare.mockImplementationOnce(async () => {
    firstEntered.resolve()
    await firstGate.promise
  })
  browser.prepare.mockImplementationOnce(async () => {
    secondEntered.resolve()
    await secondGate.promise
  })
  const first = swapActiveProfile(destination, { signal: firstCancellation.signal })
  let second: Promise<void> | undefined
  try {
    await firstEntered.promise
    const staleRequest = readActiveProfileSwitch()?.requestId ?? ''
    firstCancellation.abort()
    firstGate.resolve()
    await expect(first).rejects.toThrow('orca_profile_switch_canceled')
    second = swapActiveProfile(destination, { signal: secondCancellation.signal })
    await secondEntered.promise
    expect(cancelActiveProfileSwitch(destination, staleRequest)).toBe(false)
    expect(readActiveProfileSwitch()?.canCancel).toBe(true)
    secondCancellation.abort()
    secondGate.resolve()
    await expect(second).rejects.toThrow('orca_profile_switch_canceled')
  } finally {
    firstCancellation.abort()
    secondCancellation.abort()
    firstGate.resolve()
    secondGate.resolve()
    await Promise.allSettled([first, ...(second ? [second] : [])])
  }
})

// Quit is terminal by contract, so this ownership case stays last in this isolated test file.
it('seals late cleanup from retry, delete and transfer without unsealing a waiting quit', async () => {
  const repo = makeRepo({ id: 'late-seal-repo', path: '/tmp/orca-late-seal-repo' })
  outgoing.addRepo(repo)
  await outgoing.flushPendingOrThrowAsync()
  const spare = index.createLocalOrcaProfile({ name: 'Unopened C' }, directory).profile.id
  const before = JSON.stringify(index.loadOrCreateProfileIndex(directory))
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const cancellation = new AbortController()
  connector.pause.mockImplementation(async () => {
    entered.resolve()
    await gate.promise
    return connector.resume
  })
  const operation = swapActiveProfile(destination, { signal: cancellation.signal })
  void operation.catch(() => undefined)
  let quitting: Promise<void> | undefined
  try {
    await entered.promise
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    cancellation.abort()
    await vi.advanceTimersByTimeAsync(30_001)
    await expect(operation).rejects.toThrow('orca_profile_rollback_failed')
    expect(readActiveProfileSwitch()).toMatchObject({ phase: 'recovery', canCancel: false })
    await expect(swapActiveProfile(destination)).rejects.toThrow('orca_profile_relaunch_pending')
    await expect(
      runExclusiveProfileStoreOperation(() => deleteOrcaProfile(spare, { userDataPath: directory }))
    ).rejects.toThrow('orca_profile_relaunch_pending')
    await expect(
      runExclusiveProfileStoreOperation(async () =>
        transferOrcaProfileProject(
          {
            sourceProfileId: 'local-default',
            targetProfileId: spare,
            repoId: repo.id,
            mode: 'copy'
          },
          directory
        )
      )
    ).rejects.toThrow('orca_profile_relaunch_pending')
    expect(createdStores).toHaveLength(1)
    expect(JSON.stringify(index.loadOrCreateProfileIndex(directory))).toBe(before)
    expect(readPendingProfileProjectMoveIntents(directory)).toEqual([])
    quitting = settleProfileStoreOperationsBeforeQuit()
    let quitSettled = false
    void quitting.then(() => {
      quitSettled = true
    })
    await Promise.resolve()
    expect(quitSettled).toBe(false)
    vi.useRealTimers()
    gate.resolve()
    await quitting
    expect(connector.resume).toHaveBeenCalledOnce()
    expect(createdStores[0]?.abortProfileWritesAsync).toHaveBeenCalledOnce()
    await expect(
      runExclusiveProfileStoreOperation(async () => index.getOrcaProfileListState(directory))
    ).rejects.toThrow('orca_profile_relaunch_pending')
  } finally {
    vi.useRealTimers()
    gate.resolve()
    await operation.catch(() => undefined)
    await (quitting ?? settleProfileStoreOperationsBeforeQuit())
  }
})
