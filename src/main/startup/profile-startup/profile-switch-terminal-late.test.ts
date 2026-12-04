import { expect, it, vi } from 'vitest'
import { browser, connector, destination, outgoing } from './profile-switch-test-fixture'
import { swapActiveProfile } from './swap-active-profile'
import { readActiveProfileSwitch, stopActiveProfileSwitchForQuit } from './profile-switch-budget'
import {
  runExclusiveProfileStoreOperation,
  settleProfileStoreOperationsBeforeQuit
} from './profile-store-exclusion'
import { readProfileBrowserRestartRequired } from './profile-switch-health'
import { browserProfileOperationsAllowed } from '../../browser/sessions/browser-profile-admission'

it('stops hidden owned browser recovery at terminal quit without reopening admission or clearing restart', async () => {
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const ownerReleased = Promise.withResolvers<void>()
  connector.resume.mockImplementation(() => {
    ownerReleased.resolve()
  })
  const cancellation = new AbortController()
  browser.prepare.mockImplementation(async () => {
    cancellation.abort()
  })
  browser.restore.mockImplementation(async () => {
    entered.resolve()
    await gate.promise
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const operation = swapActiveProfile(destination, { signal: cancellation.signal })
  void operation.catch(() => undefined)
  let joined: Promise<void> | undefined
  try {
    await entered.promise
    await Promise.race([ownerReleased.promise, operation])
    await vi.advanceTimersByTimeAsync(30_001)
    await expect(operation).rejects.toThrow('orca_browser_profile_rollback_failed_restart_required')
    expect(readActiveProfileSwitch()).toBeNull()
    joined = settleProfileStoreOperationsBeforeQuit()
    stopActiveProfileSwitchForQuit()
    vi.useRealTimers()
    gate.resolve()
    await joined
    expect(browserProfileOperationsAllowed()).toBe(false)
    expect(readProfileBrowserRestartRequired()).toBe(true)
    expect(connector.resume).toHaveBeenCalledOnce()
    expect(browser.publish).not.toHaveBeenCalled()
    expect(outgoing.getProfilePersistenceDisposition()).toBe('finalized')
    await expect(runExclusiveProfileStoreOperation(async () => {})).rejects.toThrow(
      'orca_profile_relaunch_pending'
    )
  } finally {
    vi.useRealTimers()
    gate.resolve()
    await operation.catch(() => undefined)
    await (joined ?? settleProfileStoreOperationsBeforeQuit())
  }
})
