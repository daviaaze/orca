import { expect, it, vi } from 'vitest'
import { browser, connector, destination } from './profile-switch-test-fixture'
import { swapActiveProfile } from './swap-active-profile'
import { runExclusiveProfileStoreOperation } from './profile-store-exclusion'
import { readProfileBrowserRestartRequired } from './profile-switch-health'
import { browserProfileOperationsAllowed } from '../../browser/sessions/browser-profile-admission'

it.each([false, true])(
  'reopens late proven A browser only if no guest reload is needed (recreate=%s)',
  async (recreate) => {
    browser.recreate = recreate
    const restoreEntered = Promise.withResolvers<void>()
    const restoreGate = Promise.withResolvers<void>()
    const connectorReleased = Promise.withResolvers<void>()
    connector.resume.mockImplementation(() => {
      connectorReleased.resolve()
    })
    const cancellation = new AbortController()
    browser.prepare.mockImplementation(async () => {
      cancellation.abort()
    })
    browser.restore.mockImplementation(async () => {
      restoreEntered.resolve()
      await restoreGate.promise
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const operation = swapActiveProfile(destination, { signal: cancellation.signal })
    void operation.catch(() => undefined)
    try {
      await restoreEntered.promise
      // The independent A/store/proxy proof and connector release precede this browser-only delay.
      await Promise.race([connectorReleased.promise, operation])
      await vi.advanceTimersByTimeAsync(30_001)
      await expect(operation).rejects.toThrow(
        'orca_browser_profile_rollback_failed_restart_required'
      )
      expect(readProfileBrowserRestartRequired()).toBe(true)
      expect(browserProfileOperationsAllowed()).toBe(false)
      vi.useRealTimers()
      restoreGate.resolve()
      await vi.waitFor(async () => {
        await expect(
          runExclusiveProfileStoreOperation(async () => 'A still owns its store')
        ).resolves.toBe('A still owns its store')
      })
      expect(browserProfileOperationsAllowed()).toBe(!recreate)
      expect(readProfileBrowserRestartRequired()).toBe(recreate)
    } finally {
      vi.useRealTimers()
      restoreGate.resolve()
      await operation.catch(() => undefined)
    }
  }
)
