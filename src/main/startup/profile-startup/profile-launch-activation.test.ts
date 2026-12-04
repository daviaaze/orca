import { expect, it, vi } from 'vitest'
import { createProfileLaunchActivation } from './profile-launch-activation'

vi.mock('./profile-launch-dialogs', () => ({ showProfileLaunchFailure: vi.fn() }))

it('holds documents and ordinary activations behind queued startup and profile switches', async () => {
  const ready = Promise.withResolvers<boolean>()
  const entered = Promise.withResolvers<void>()
  const switchB = Promise.withResolvers<void>()
  const finished = Promise.withResolvers<void>()
  let active = 'A'
  const deliveries: { active: string; argv: readonly string[] }[] = []
  const failures: unknown[] = []
  const activate = createProfileLaunchActivation({
    whenReady: () => ready.promise,
    switchProfile: async (profileId) => {
      if (profileId === 'B') {
        entered.resolve()
        await switchB.promise
      }
      active = profileId
    },
    activate: (argv) => {
      deliveries.push({ active, argv })
      if (active === 'C') {
        finished.resolve()
      }
    },
    onFailure: (error) => {
      failures.push(error)
    }
  })
  activate(['--orca-profile=B', '/B.md'])
  activate(['/ordinary.md'])
  activate(['--orca-profile=C', 'orca://skill-share/C'])
  expect(deliveries).toEqual([])
  ready.resolve(true)
  await entered.promise
  expect(deliveries).toEqual([])
  switchB.resolve()
  await finished.promise

  expect(deliveries).toEqual([
    { active: 'B', argv: ['--orca-profile=B', '/B.md'] },
    { active: 'B', argv: ['/ordinary.md'] },
    { active: 'C', argv: ['--orca-profile=C', 'orca://skill-share/C'] }
  ])
  expect(failures).toEqual([])
})

it('never delivers rejected launch payloads to the outgoing profile and permits later activation', async () => {
  const finished = Promise.withResolvers<void>()
  const delivered: (readonly string[])[] = []
  const errors: string[] = []
  const activate = createProfileLaunchActivation({
    whenReady: async () => true,
    switchProfile: async (profileId) => {
      throw new Error(profileId === 'unknown' ? 'unknown target' : 'persistence refused')
    },
    activate: (argv) => {
      delivered.push(argv)
      finished.resolve()
    },
    onFailure: (error) => {
      errors.push(String(error))
    }
  })

  activate(['--orca-profile=unknown', '/private.md'])
  activate(['--orca-profile=B', 'orca://skill-share/private'])
  activate(['/normal.md'])
  await finished.promise

  expect(delivered).toEqual([['/normal.md']])
  expect(errors).toEqual(['Error: unknown target', 'Error: persistence refused'])
})

it('drops a canceled launch without a refusal dialog and lets the next activation through', async () => {
  const finished = Promise.withResolvers<void>()
  const delivered: (readonly string[])[] = []
  const errors: unknown[] = []
  const activate = createProfileLaunchActivation({
    whenReady: async () => true,
    switchProfile: async () => {
      throw new Error('orca_profile_switch_canceled')
    },
    activate: (argv) => {
      delivered.push(argv)
      finished.resolve()
    },
    onFailure: (error) => {
      errors.push(error)
    }
  })

  activate(['--orca-profile=B', '/private.md'])
  activate(['/ordinary.md'])
  await finished.promise

  expect(delivered).toEqual([['/ordinary.md']])
  expect(errors).toEqual([])
})

it('keeps invalid launches and later activations behind the open refusal dialog', async () => {
  const shown = Promise.withResolvers<void>()
  const closed = Promise.withResolvers<void>()
  const finished = Promise.withResolvers<void>()
  const delivered: (readonly string[])[] = []
  const activate = createProfileLaunchActivation({
    whenReady: async () => true,
    switchProfile: async () => {},
    activate: (argv) => {
      delivered.push(argv)
      finished.resolve()
    },
    onFailure: async () => {
      shown.resolve()
      await closed.promise
    }
  })
  activate(['--orca-profile=../invalid', '/private.md'])
  await shown.promise
  activate(['/ordinary.md'])
  expect(delivered).toEqual([])
  closed.resolve()
  await finished.promise
  expect(delivered).toEqual([['/ordinary.md']])
})
