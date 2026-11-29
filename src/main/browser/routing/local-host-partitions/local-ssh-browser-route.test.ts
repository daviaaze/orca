import { expect, it } from 'vitest'
import { LocalSshBrowserRoute } from './local-ssh-browser-route'
import type { BrowserNetworkExecutionRoute } from '../../network/execution-routes/browser-network-execution-route-contract'

it('joins a late route resolution and its teardown before a profile can reuse the target', async () => {
  const resolving = Promise.withResolvers<BrowserNetworkExecutionRoute>()
  const retiring = Promise.withResolvers<void>()
  const route = new LocalSshBrowserRoute('same-target', {
    getAuthority: () => ({ providerEpoch: 'A', connectionGeneration: 1 }),
    resolveExecutionRoute: () => resolving.promise
  })
  const probing = route.probeForwarding()
  let closed = false
  const closing = route.close().then(() => {
    closed = true
  })
  try {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(closed).toBe(false)
    resolving.resolve({
      key: 'A',
      isValid: () => true,
      connect: () => {
        throw new Error('No connections belong in a teardown')
      },
      close: () => retiring.promise
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(closed).toBe(false)
    retiring.resolve()
    await closing
    expect(await probing).toBe('ssh-unavailable')
  } finally {
    resolving.resolve({
      key: 'A',
      isValid: () => false,
      connect: () => {
        throw new Error('Closed')
      },
      close: () => retiring.promise
    })
    retiring.resolve()
    await Promise.allSettled([probing, closing])
  }
})
