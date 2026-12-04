import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { quitLab, emitQuitEvent } from './profile-quit-test-fixture'
import { fakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { Store } from '../../persistence/loading-store/store'
import { createSqliteTestStore } from '../../persistence/persistence-test-harness'

let directory = ''
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-terminal-profile-'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

async function startQuitLab() {
  // Process-lifetime module state must be loaded after the fixture's reset for each terminal quit.
  const { setAppEnvironment } = await import('../../../shared/app-lifecycle/app-environment')
  setAppEnvironment(fakeAppEnvironment({ getPath: () => directory }))
  const index = await import('../../orca-profiles/profile-index-store')
  const paths = await import('../../orca-profiles/profile-storage-paths')
  const stores = await import('../../persistence/loading-store/store-swap')
  const exclusion = await import('../profile-startup/profile-store-exclusion')
  const browserAdmission = await import('../../browser/sessions/browser-profile-admission')
  vi.spyOn(browserAdmission, 'hasBrowserProfileOwner').mockReturnValue(false)
  const { swapActiveProfile } = await import('../profile-startup/swap-active-profile')
  const { installMainProcessQuitHandlers } = await import('./main-process-quit')
  paths.initOrcaProfilePaths()
  const active = index.ensureActiveOrcaProfile(directory)
  const outgoing = createSqliteTestStore(Store, {
    profileId: active.profile.id,
    dataFile: active.dataFile
  })
  quitLab.state.store = stores.makeSwappableStore(outgoing)
  quitLab.state.activeOrcaProfile = active
  const target = index.createLocalOrcaProfile({ name: 'B' }, directory).profile.id
  installMainProcessQuitHandlers()
  return { index, stores, exclusion, swapActiveProfile, outgoing, target }
}

it('reaches the existing quit finalizer when owned switch cleanup hangs, without closing a live writer', async () => {
  const lab = await startQuitLab()
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  quitLab.pauseConnector.mockImplementation(async () => {
    entered.resolve()
    await gate.promise
    return quitLab.resumeConnector
  })
  const pending = lab.swapActiveProfile(lab.target)
  void pending.catch(() => undefined)
  const finalSave = vi.spyOn(lab.outgoing, 'flushFinalOrThrowAsync')
  try {
    await Promise.race([entered.promise, pending])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    emitQuitEvent('before-quit')
    emitQuitEvent('will-quit')
    await vi.waitFor(() => expect(quitLab.shutdownStarted).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(20_001)
    expect(quitLab.quit).toHaveBeenCalledOnce()
    expect(quitLab.events).toEqual(['browser-routes', 'ssh', 'pty', 'watchers', 'quit'])
    expect(finalSave).not.toHaveBeenCalled()
    expect(quitLab.closeDocuments).not.toHaveBeenCalled()
    expect(quitLab.closeExtensions).not.toHaveBeenCalled()
    expect(quitLab.releaseAdmission).not.toHaveBeenCalled()
    vi.useRealTimers()
    gate.resolve()
    await pending.catch(() => undefined)
    await lab.exclusion.settleProfileStoreOperationsBeforeQuit()
    await nextTurn()
    expect(quitLab.resumeConnector).not.toHaveBeenCalled()
    expect(finalSave).not.toHaveBeenCalled()
    expect(quitLab.checkpoint).not.toHaveBeenCalled()
    expect(lab.index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
    await expect(lab.exclusion.runExclusiveProfileStoreOperation(async () => {})).rejects.toThrow(
      'orca_profile_relaunch_pending'
    )
  } finally {
    vi.useRealTimers()
    gate.resolve()
    await pending.catch(() => undefined)
    await lab.exclusion.settleProfileStoreOperationsBeforeQuit()
    await nextTurn()
  }
})

it('does not resume or reschedule a maintained writer whose rollback completes after terminal quit', async () => {
  const lab = await startQuitLab()
  const resumed = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const cancellation = new AbortController()
  const acquire = lab.outgoing.beginProfileMaintenance.bind(lab.outgoing)
  vi.spyOn(lab.outgoing, 'beginProfileMaintenance').mockImplementation(async () => {
    const maintenance = await acquire()
    cancellation.abort()
    return {
      resume: async () => {
        resumed.resolve()
        await gate.promise
        await maintenance.resume()
      }
    }
  })
  const pending = lab.swapActiveProfile(lab.target, { signal: cancellation.signal })
  void pending.catch(() => undefined)
  const saved = vi.spyOn(lab.outgoing, 'flushFinalOrThrowAsync')
  const frozen = vi.spyOn(lab.outgoing, 'freezeWritesAsync')
  try {
    await Promise.race([resumed.promise, pending])
    emitQuitEvent('before-quit')
    emitQuitEvent('will-quit')
    await nextTurn()
    expect(saved).not.toHaveBeenCalled()
    gate.resolve()
    await pending.catch(() => undefined)
    await lab.exclusion.settleProfileStoreOperationsBeforeQuit()
    await vi.waitFor(() => expect(quitLab.quit).toHaveBeenCalledOnce())
    expect(quitLab.resumeConnector).not.toHaveBeenCalled()
    expect(lab.outgoing.getProfilePersistenceDisposition()).toBe('finalized')
    expect(saved).toHaveBeenCalledOnce()
    expect(frozen).toHaveBeenCalledOnce()
    expect(lab.outgoing.hasUnpersistedChanges()).toBe(false)
  } finally {
    gate.resolve()
    await pending.catch(() => undefined)
    await lab.exclusion.settleProfileStoreOperationsBeforeQuit()
  }
})

it.each([false, true])(
  'finalizes the confirmed owner after rollback or synchronous commit (committed=%s)',
  async (commit) => {
    const lab = await startQuitLab()
    if (commit) {
      await lab.swapActiveProfile(lab.target)
    } else {
      const cancellation = new AbortController()
      quitLab.pauseConnector.mockImplementationOnce(async () => {
        cancellation.abort()
        return quitLab.resumeConnector
      })
      await expect(
        lab.swapActiveProfile(lab.target, { signal: cancellation.signal })
      ).rejects.toThrow('orca_profile_switch_canceled')
      lab.outgoing.updateUI({ activeView: 'settings' })
      await lab.outgoing.flushPendingOrThrowAsync()
      expect(lab.outgoing.hasUnpersistedChanges()).toBe(false)
    }
    const confirmed = lab.stores.captureProfileStore(quitLab.state.store!)
    const finalSave = vi.spyOn(confirmed, 'flushFinalOrThrowAsync')
    emitQuitEvent('before-quit')
    emitQuitEvent('will-quit')
    await vi.waitFor(() => expect(quitLab.quit).toHaveBeenCalledOnce())
    expect(finalSave).toHaveBeenCalledOnce()
    expect(quitLab.checkpoint).toHaveBeenCalledWith(confirmed)
    expect(confirmed).toBe(commit ? quitLab.createdStores[0] : lab.outgoing)
    expect(confirmed.getProfilePersistenceDisposition()).toBe('finalized')
    expect(quitLab.closeDocuments).toHaveBeenCalledOnce()
    expect(quitLab.closeExtensions).toHaveBeenCalledOnce()
    expect(quitLab.releaseAdmission).toHaveBeenCalledOnce()
  }
)

it('preserves an already confirmed Store close when an unrelated browser teardown hits the deadline', async () => {
  const lab = await startQuitLab()
  const cookieGate = Promise.withResolvers<void>()
  quitLab.closeCookies.mockImplementation(() => cookieGate.promise)
  const saved = Promise.withResolvers<void>()
  const freeze = lab.outgoing.freezeWritesAsync.bind(lab.outgoing)
  const admissionReleased = Promise.withResolvers<void>()
  quitLab.releaseAdmission.mockImplementationOnce(() => {
    admissionReleased.resolve()
  })
  vi.spyOn(lab.outgoing, 'freezeWritesAsync').mockImplementation(async () => {
    await freeze()
    saved.resolve()
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    emitQuitEvent('before-quit')
    emitQuitEvent('will-quit')
    await saved.promise
    await admissionReleased.promise
    expect(quitLab.releaseAdmission).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(20_001)
    expect(quitLab.quit).toHaveBeenCalledOnce()
    expect(quitLab.closeDocuments).toHaveBeenCalledOnce()
    expect(quitLab.closeExtensions).toHaveBeenCalledOnce()
    expect(lab.outgoing.getProfilePersistenceDisposition()).toBe('finalized')
  } finally {
    vi.useRealTimers()
    cookieGate.resolve()
  }
})

it('does not close or steal an active non-switch exclusive writer on the terminal deadline', async () => {
  const lab = await startQuitLab()
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const ownership = lab.exclusion.runExclusiveProfileStoreOperation(async () => {
    entered.resolve()
    await gate.promise
    lab.outgoing.updateUI({ activeView: 'settings' })
    await lab.outgoing.flushPendingOrThrowAsync()
  })
  const finalSave = vi.spyOn(lab.outgoing, 'flushFinalOrThrowAsync')
  try {
    await entered.promise
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    emitQuitEvent('before-quit')
    emitQuitEvent('will-quit')
    await vi.waitFor(() => expect(quitLab.shutdownStarted).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(20_001)
    expect(quitLab.quit).toHaveBeenCalledOnce()
    expect(quitLab.events).toEqual(['browser-routes', 'ssh', 'pty', 'watchers', 'quit'])
    expect(finalSave).not.toHaveBeenCalled()
    expect(quitLab.releaseAdmission).not.toHaveBeenCalled()
    vi.useRealTimers()
    gate.resolve()
    await ownership
    expect(lab.outgoing.hasUnpersistedChanges()).toBe(false)
    expect(finalSave).not.toHaveBeenCalled()
    await expect(lab.exclusion.runExclusiveProfileStoreOperation(async () => {})).rejects.toThrow(
      'orca_profile_relaunch_pending'
    )
  } finally {
    vi.useRealTimers()
    gate.resolve()
    await ownership
  }
})
