import { expect, it, vi } from 'vitest'
import { destination, directory, outgoing } from './profile-switch-test-fixture'
import { swapActiveProfile } from './swap-active-profile'
import { runProfileOperation } from '../../persistence/loading-store/profile-operation-admission'
import { getOrcaProfileListState } from '../../orca-profiles/profile-index-store'
import { browserProfileOperationsAllowed } from '../../browser/sessions/browser-profile-admission'

it('joins a rejected acquisition and permits a durable write only after the outgoing owner restores', async () => {
  const cancellation = new AbortController()
  const acquire = outgoing.beginProfileMaintenance.bind(outgoing)
  vi.spyOn(outgoing, 'beginProfileMaintenance').mockImplementation((options) => {
    cancellation.abort()
    return acquire(options)
  })
  await expect(swapActiveProfile(destination, { signal: cancellation.signal })).rejects.toThrow(
    'orca_profile_switch_canceled'
  )
  runProfileOperation(() => outgoing.updateUI({ activeView: 'settings' }))
  await outgoing.flushPendingOrThrowAsync()
  expect(outgoing.hasUnpersistedChanges()).toBe(false)
  expect(browserProfileOperationsAllowed()).toBe(true)
  expect(getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
})

// A quit-owned writer is terminal: run this case last in its isolated module.
it('keeps admitted mutations fenced when acquisition rejects after the outgoing writer finalized', async () => {
  const acquire = outgoing.beginProfileMaintenance.bind(outgoing)
  vi.spyOn(outgoing, 'beginProfileMaintenance').mockImplementation(async (options) => {
    await outgoing.freezeWritesAsync()
    return acquire(options)
  })
  await expect(swapActiveProfile(destination)).rejects.toThrow('orca_profile_rollback_failed')
  const mutate = vi.fn(() => outgoing.updateUI({ activeView: 'settings' }))
  expect(() => runProfileOperation(mutate)).toThrow('orca_profile_switch_pending')
  expect(mutate).not.toHaveBeenCalled()
  expect(browserProfileOperationsAllowed()).toBe(false)
  expect(getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
})
