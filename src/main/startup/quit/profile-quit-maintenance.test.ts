import { expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { getActiveViewPreferenceFile } from '../../persistence/preferences/active-view-preference'
import { startQuitLab } from './profile-quit-test-lab'
import { quitLab, emitQuitEvent } from './profile-quit-test-fixture'
import type { Store } from '../../persistence/loading-store/store'
import {
  closeTestStores,
  makeRepo,
  readPersistedState,
  readPersistedStateJson
} from '../../persistence/persistence-test-harness'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'

type Hold = 'pause-abort' | 'pause-handle' | 'resume'

function holdOwnedMaintenance(store: Store, phase: Hold, cancellation: AbortController) {
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const acquire = store.beginProfileMaintenance.bind(store)
  const pause = ProfileStateSqliteAuthority.prototype.pauseForMaintenance
  if (phase === 'pause-abort') {
    const drain = ProfileStateSqliteAuthority.prototype.drainBackups
    vi.spyOn(store, 'beginProfileMaintenance').mockImplementation((options) => {
      // Hold the actual file-work drain after maintenance admission and before its abort check.
      vi.spyOn(ProfileStateSqliteAuthority.prototype, 'drainBackups').mockImplementationOnce(
        async function (this: ProfileStateSqliteAuthority) {
          entered.resolve()
          await gate.promise
          await drain.call(this)
        }
      )
      return acquire(options)
    })
  } else {
    vi.spyOn(ProfileStateSqliteAuthority.prototype, 'pauseForMaintenance').mockImplementation(
      async function (this: ProfileStateSqliteAuthority) {
        const held = await pause.call(this)
        if (phase === 'pause-handle') {
          entered.resolve()
          await gate.promise
          return held
        }
        return {
          resume: async () => {
            const resuming = held.resume()
            entered.resolve()
            await gate.promise
            await resuming
          }
        }
      }
    )
    if (phase === 'resume') {
      vi.spyOn(store, 'beginProfileMaintenance').mockImplementation(async (options) => {
        const held = await acquire(options)
        cancellation.abort()
        return held
      })
    }
  }
  return { entered: entered.promise, release: () => gate.resolve() }
}

it.each<Hold>(['pause-abort', 'pause-handle', 'resume'])(
  'persists dirty A and its quit checkpoint when owned %s settles before the terminal cutoff',
  async (phase) => {
    const lab = await startQuitLab()
    const cancellation = new AbortController()
    const hold = holdOwnedMaintenance(lab.outgoing, phase, cancellation)
    const pending = lab.swapActiveProfile(lab.target, { signal: cancellation.signal })
    void pending.catch(() => undefined)
    try {
      await Promise.race([hold.entered, pending])
      lab.outgoing.addRepo(
        makeRepo({
          id: 'dirty-during-maintenance',
          path: '/tmp/quit-dirty',
          displayName: 'Unsaved A'
        })
      )
      lab.outgoing.updateUI({ activeView: 'settings' })
      expect(lab.outgoing.hasUnpersistedChanges()).toBe(true)
      quitLab.state.core.checkpointProfile.mockImplementationOnce(async (store: Store | null) => {
        quitLab.checkpoint(store)
        store?.addRepo(
          makeRepo({
            id: 'terminal-checkpoint',
            path: '/tmp/quit-snapshot',
            displayName: 'Quit snapshot'
          })
        )
        await store?.flushPendingOrThrowAsync()
      })
      emitQuitEvent('before-quit')
      emitQuitEvent('will-quit')
      expect(quitLab.releaseAdmission).not.toHaveBeenCalled()
      hold.release()
      await pending.catch(() => undefined)
      await lab.exclusion.settleProfileStoreOperationsBeforeQuit()
      await vi.waitFor(() => expect(quitLab.quit).toHaveBeenCalledOnce())
      const snapshot = readPersistedState(lab.active.dataFile, lab.active.profile.id)
      expect(snapshot.repos).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'dirty-during-maintenance', displayName: 'Unsaved A' }),
          expect.objectContaining({ id: 'terminal-checkpoint', displayName: 'Quit snapshot' })
        ])
      )
      const activeView: unknown = JSON.parse(
        readFileSync(getActiveViewPreferenceFile(lab.active.dataFile), 'utf8')
      )
      expect(activeView).toEqual({ activeView: 'settings' })
      expect(lab.index.getOrcaProfileListState(lab.directory).activeProfileId).toBe(
        lab.active.profile.id
      )
      expect(quitLab.resumeConnector).not.toHaveBeenCalled()
      expect(quitLab.releaseAdmission).toHaveBeenCalledOnce()
    } finally {
      hold.release()
      cancellation.abort()
      await pending.catch(() => undefined)
      await lab.exclusion.settleProfileStoreOperationsBeforeQuit()
    }
  }
)

it.each<Hold>(['pause-abort', 'pause-handle', 'resume'])(
  'never schedules or writes dirty A when owned %s completes only after terminal abandonment',
  async (phase) => {
    const lab = await startQuitLab()
    const cancellation = new AbortController()
    const hold = holdOwnedMaintenance(lab.outgoing, phase, cancellation)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const pending = lab.swapActiveProfile(lab.target, { signal: cancellation.signal })
    void pending.catch(() => undefined)
    try {
      await Promise.race([hold.entered, pending])
      const before = readPersistedStateJson(lab.active.dataFile, lab.active.profile.id)
      const viewBefore = readFileSync(getActiveViewPreferenceFile(lab.active.dataFile), 'utf8')
      lab.outgoing.addRepo(
        makeRepo({ id: 'must-not-write-after-cutoff', path: '/tmp/quit-abandoned' })
      )
      lab.outgoing.updateUI({ activeView: 'settings' })
      const writeDomains = vi.spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
      const writeSnapshot = vi.spyOn(
        ProfileStateSqliteAuthority.prototype,
        'writeCompleteSerializedDomains'
      )
      const restoreIdentity = vi.spyOn(lab.outgoing, 'restoreProfilePaneIdentity')
      emitQuitEvent('before-quit')
      emitQuitEvent('will-quit')
      await vi.waitFor(() => expect(quitLab.shutdownStarted).toHaveBeenCalledOnce())
      await vi.advanceTimersByTimeAsync(20_001)
      expect(quitLab.quit).toHaveBeenCalledOnce()
      expect(quitLab.releaseAdmission).not.toHaveBeenCalled()
      const timerCount = timers.mock.calls.length
      const writeCount = writeDomains.mock.calls.length + writeSnapshot.mock.calls.length
      hold.release()
      await pending.catch(() => undefined)
      await lab.exclusion.settleProfileStoreOperationsBeforeQuit()
      expect(timers.mock.calls.length).toBe(timerCount)
      expect(writeDomains.mock.calls.length + writeSnapshot.mock.calls.length).toBe(writeCount)
      expect(readPersistedStateJson(lab.active.dataFile, lab.active.profile.id)).toBe(before)
      expect(readFileSync(getActiveViewPreferenceFile(lab.active.dataFile), 'utf8')).toBe(
        viewBefore
      )
      expect(quitLab.resumeConnector).not.toHaveBeenCalled()
      expect(quitLab.checkpoint).not.toHaveBeenCalled()
      expect(restoreIdentity).not.toHaveBeenCalled()
      expect(quitLab.closeDocuments).not.toHaveBeenCalled()
      expect(quitLab.closeExtensions).not.toHaveBeenCalled()
    } finally {
      timers.mockRestore()
      vi.useRealTimers()
      hold.release()
      cancellation.abort()
      await pending.catch(() => undefined)
      await lab.exclusion.settleProfileStoreOperationsBeforeQuit()
      if (phase === 'pause-abort') {
        await expect(closeTestStores()).rejects.toThrow('orca_profile_switch_quitting')
      }
    }
  }
)
