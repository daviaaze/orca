import { createConnection } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import {
  closeAllLocalSshBrowserRoutes,
  retainLocalSshBrowserRoute,
  type LocalSshBrowserRouteDependencies
} from './local-ssh-browser-route'
import * as hostShutdown from '../../../startup/quit/host-shutdown-state'

afterEach(async () => {
  try {
    await closeAllLocalSshBrowserRoutes()
  } finally {
    vi.restoreAllMocks()
  }
})

it('closes owned route listeners at terminal quit and refuses both pending and later retention', async () => {
  // The shared Vitest worker must not inherit an irreversible process-lifetime quit flag.
  const shuttingDown = vi.spyOn(hostShutdown, 'isHostShuttingDown').mockReturnValue(false)
  const dependencies: LocalSshBrowserRouteDependencies = {
    getAuthority: () => ({ providerEpoch: 'quit-lab', connectionGeneration: 1 }),
    resolveExecutionRoute: async () => {
      throw new Error('The listener test must not start SSH')
    }
  }
  const initial = await retainLocalSshBrowserRoute('owned-before-quit', dependencies)
  const pending = retainLocalSshBrowserRoute('listen-racing-quit', dependencies)
  void pending.catch(() => undefined)
  shuttingDown.mockReturnValue(true)
  try {
    await closeAllLocalSshBrowserRoutes()
    await expect(retainLocalSshBrowserRoute('after-quit', dependencies)).rejects.toThrow(
      'browser_local_route_closed'
    )
    await expect(pending).rejects.toThrow('browser_local_route_closed')
    const connected = Promise.withResolvers<boolean>()
    const socket = createConnection(initial)
    socket.once('connect', () => {
      socket.destroy()
      connected.resolve(true)
    })
    socket.once('error', () => {
      socket.destroy()
      connected.resolve(false)
    })
    expect(await connected.promise).toBe(false)
  } finally {
    await closeAllLocalSshBrowserRoutes()
  }
})
