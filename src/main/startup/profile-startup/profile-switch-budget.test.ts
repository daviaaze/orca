import { expect, it, vi } from 'vitest'
import { browser, destination, directory, native, outgoing } from './profile-switch-test-fixture'
import { swapActiveProfile } from './swap-active-profile'
import { cancelActiveProfileSwitch, readActiveProfileSwitch } from './profile-switch-budget'
import * as index from '../../orca-profiles/profile-index-store'
import * as admission from '../../browser/sessions/browser-profile-admission'
import { mainProcessState } from '../main-process-state'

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

it('accepts a request immediately before browser teardown and never retires the outgoing guest', async () => {
  let teardownStarted = false
  browser.prepare.mockImplementation(
    async (
      _incoming: unknown,
      _settings: unknown,
      _tabs: unknown,
      _signal: AbortSignal,
      beforeTeardown: () => void
    ) => {
      const progress = readActiveProfileSwitch()
      expect(cancelActiveProfileSwitch(destination, progress?.requestId ?? '')).toBe(true)
      beforeTeardown()
      teardownStarted = true
    }
  )
  await expect(swapActiveProfile(destination)).rejects.toThrow('orca_profile_switch_canceled')
  expect(teardownStarted).toBe(false)
  expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
  expect(admission.browserProfileOperationsAllowed()).toBe(true)
})

it('closes cancellation synchronously at teardown, before its progress frame arrives', async () => {
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  browser.prepare.mockImplementation(
    async (
      _incoming: unknown,
      _settings: unknown,
      _tabs: unknown,
      _signal: AbortSignal,
      beforeTeardown: () => void
    ) => {
      beforeTeardown()
      entered.resolve()
      await gate.promise
    }
  )
  const operation = swapActiveProfile(destination)
  try {
    await entered.promise
    const progress = readActiveProfileSwitch()
    expect(progress).toMatchObject({ canCancel: false, phase: 'browser-retiring' })
    expect(cancelActiveProfileSwitch(destination, progress?.requestId ?? '')).toBe(false)
    gate.resolve()
    await operation
    expect(index.getOrcaProfileListState(directory).activeProfileId).toBe(destination)
    expect(browser.restore).not.toHaveBeenCalled()
  } finally {
    gate.resolve()
    await operation.catch(() => undefined)
  }
})

it('still expires the deadline after closing user Cancel, without calling it a clean cancellation', async () => {
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  browser.prepare.mockImplementation(
    async (
      _incoming: unknown,
      _settings: unknown,
      _tabs: unknown,
      _signal: AbortSignal,
      beforeTeardown: () => void
    ) => {
      beforeTeardown()
      now += 60_001
    }
  )
  await expect(swapActiveProfile(destination)).rejects.toThrow('orca_profile_persistence_timeout')
  expect(browser.restore).toHaveBeenCalledOnce()
  expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
  expect(admission.browserProfileOperationsAllowed()).toBe(true)
})

it('does not roll back when cancellation races the committed disk owner', async () => {
  const cancellation = new AbortController()
  let observed: { canCancel: boolean; phase: string } | null = null
  let cancelAccepted: boolean | undefined
  native.apply.mockImplementation(() => {
    observed = readActiveProfileSwitch()
    cancelAccepted = cancelActiveProfileSwitch(
      destination,
      readActiveProfileSwitch()?.requestId ?? ''
    )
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
  ).rejects.toThrow('orca_profile_persistence_timeout')
  expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
  expect(admission.browserProfileOperationsAllowed()).toBe(true)
})
