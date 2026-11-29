import { afterEach, expect, it, vi } from 'vitest'
import { pauseProfileOperations } from '../../../persistence/loading-store/profile-operation-admission'
import { waitForWorktreeTerminalProvisioning } from './runtime-worktree-provisioning-deadline'

afterEach(() => vi.useRealTimers())

it('releases the create reply at the deadline but drains unfinished terminal writes before cutover', async () => {
  vi.useFakeTimers()
  const { promise, resolve } = Promise.withResolvers<void>()
  let written = false
  const pending = promise.then(() => {
    written = true
  })
  try {
    const reply = waitForWorktreeTerminalProvisioning(pending)
    let replied = false
    void reply.then(() => {
      replied = true
    })
    await vi.advanceTimersByTimeAsync(9999)
    expect(replied).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(replied).toBe(true)
    await reply
    const barrier = pauseProfileOperations()
    let drained = false
    void barrier.drained.then(() => {
      drained = true
    })
    try {
      await Promise.resolve()
      expect(drained).toBe(false)
      expect(written).toBe(false)
    } finally {
      resolve()
      await barrier.drained
      barrier.resume()
    }
    expect(written).toBe(true)
  } finally {
    resolve()
    await pending
  }
})
