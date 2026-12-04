import type { Duplex } from 'node:stream'
import type {
  BrowserNetworkExecutionRoute,
  BrowserNetworkExecutionRouteResolver
} from '../../network/execution-routes/browser-network-execution-route-contract'
import type { BrowserNetworkTunnelOpen } from '../../../../shared/browser/network/tunnels/browser-network-tunnel-protocol'
import type { SshTargetSummary } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { openExecutionRouteSocketAsDuplex } from '../../network/tunnels/execution-route-socket-duplex'
import { RemoteBrowserSocksServer } from '../../network/tunnels/remote-browser-socks-server'
import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'

/** Any registered target may carry a route, including the runtime-owned ones recipes connect. */
export function requireLocalSshBrowserRouteTarget(
  target: Pick<SshTargetSummary, 'generation'> | undefined,
  expectedGeneration?: unknown
): void {
  if (!target) {
    throw new Error('browser_local_route_target_invalid')
  }
  if (
    expectedGeneration !== undefined &&
    (typeof expectedGeneration !== 'number' || target.generation !== expectedGeneration)
  ) {
    throw new Error('browser_local_route_target_stale')
  }
}

export type LocalSshBrowserRouteDependencies = {
  resolveExecutionRoute: BrowserNetworkExecutionRouteResolver
  getAuthority: (targetId: string) => { providerEpoch: string; connectionGeneration: number }
}

// Keep the SOCKS port stable across SSH reconnects for sessions already proxied through it.
export class LocalSshBrowserRoute {
  private readonly socks: RemoteBrowserSocksServer
  private executionRoute: BrowserNetworkExecutionRoute | null = null
  private routePromise: Promise<BrowserNetworkExecutionRoute> | null = null
  private listenPromise: Promise<{ host: string; port: number }> | null = null
  // Cancels a route still being resolved, such as a host relay being installed.
  private readonly closing = new AbortController()
  private closed = false
  private closePromise: Promise<void> | null = null
  private routeCleanup: Promise<void> = Promise.resolve()

  constructor(
    private readonly targetId: string,
    private readonly dependencies: LocalSshBrowserRouteDependencies
  ) {
    this.socks = new RemoteBrowserSocksServer({
      open: (target) => this.openTarget(target)
    })
  }

  listen(): Promise<{ host: string; port: number }> {
    if (this.closed) {
      return Promise.reject(new Error('browser_local_route_closed'))
    }
    this.listenPromise ??= this.socks.listen()
    return this.listenPromise
  }

  close(): Promise<void> {
    if (!this.closePromise) {
      this.closed = true
      this.closing.abort()
      this.closePromise = this.closeOwnedRoutes()
    }
    return this.closePromise
  }

  private async closeOwnedRoutes(): Promise<void> {
    const pending = this.routePromise
    this.retireExecutionRoute()
    const results = await Promise.allSettled([
      this.socks.close(),
      (async () => {
        await pending?.catch(() => {})
        await this.routeCleanup
      })()
    ])
    const failures = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    )
    if (failures.length) {
      throw new AggregateError(failures, 'Browser SSH route cleanup failed')
    }
  }

  private closeExecutionRoute(route: BrowserNetworkExecutionRoute): Promise<void> {
    const closing = Promise.resolve().then(() => route.close())
    this.routeCleanup = Promise.allSettled([this.routeCleanup, closing]).then((results) => {
      const failures = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : []
      )
      if (failures.length) {
        throw new AggregateError(failures, 'Browser SSH execution route cleanup failed')
      }
    })
    void this.routeCleanup.catch(() => {})
    return closing
  }

  private async openTarget(target: BrowserNetworkTunnelOpen): Promise<Duplex> {
    const route = await this.requireExecutionRoute()
    return openExecutionRouteSocketAsDuplex(route.connect(target))
  }

  /** Resolving the route probes the host's forwarding policy and starts a relay where forwarding stops at loopback. */
  async probeForwarding(): Promise<'ok' | 'forwarding-blocked' | 'ssh-unavailable'> {
    let route: Awaited<ReturnType<BrowserNetworkExecutionRouteResolver>>
    try {
      // A host that refused forwarding may run the relay now (Node installed, a session slot free).
      if (this.executionRoute?.forwardingBlocked) {
        this.retireExecutionRoute()
      }
      route = await this.requireExecutionRoute()
    } catch {
      return 'ssh-unavailable'
    }
    return route.forwardingBlocked ? 'forwarding-blocked' : 'ok'
  }

  private async requireExecutionRoute(): Promise<
    Awaited<ReturnType<BrowserNetworkExecutionRouteResolver>>
  > {
    if (this.closed) {
      throw new Error('browser_local_route_closed')
    }
    const current = this.executionRoute
    if (current?.isValid()) {
      return current
    }
    this.routePromise ??= this.resolveFreshRoute().finally(() => {
      this.routePromise = null
    })
    return this.routePromise
  }

  private retireExecutionRoute(): void {
    const stale = this.executionRoute
    this.executionRoute = null
    if (stale) {
      void this.closeExecutionRoute(stale).catch(() => {})
    }
  }

  private async resolveFreshRoute(): Promise<
    Awaited<ReturnType<BrowserNetworkExecutionRouteResolver>>
  > {
    this.retireExecutionRoute()
    const authority = this.dependencies.getAuthority(this.targetId)
    const route = await this.dependencies.resolveExecutionRoute({
      executionHost: {
        kind: 'ssh',
        targetId: this.targetId,
        providerEpoch: authority.providerEpoch,
        connectionGeneration: authority.connectionGeneration
      },
      // SSH uses executionHost authority; runtimeId and runtimeRevision apply only to native/WSL.
      runtimeId: 'local-ssh-browser-route',
      runtimeRevision: 0,
      signal: this.closing.signal
    })
    if (this.closed) {
      await this.closeExecutionRoute(route)
      throw new Error('browser_local_route_closed')
    }
    this.executionRoute = route
    void route.whenInvalidated?.then(() => {
      if (this.executionRoute !== route) {
        return
      }
      this.executionRoute = null
      void this.closeExecutionRoute(route).catch(() => {})
    })
    return route
  }
}

const routesByTargetId = new Map<string, LocalSshBrowserRoute>()

async function defaultDependencies(): Promise<LocalSshBrowserRouteDependencies> {
  const [{ resolveBrowserNetworkExecutionRoute }, authority] = await Promise.all([
    import('../../network/execution-routes/browser-network-execution-route-dispatch'),
    import('../../../ssh/connection/authority/ssh-provider-authority')
  ])
  return {
    resolveExecutionRoute: resolveBrowserNetworkExecutionRoute,
    getAuthority: (targetId) => authority.getSshProviderAuthority(targetId)
  }
}

export async function retainLocalSshBrowserRoute(
  targetId: string,
  dependencies?: LocalSshBrowserRouteDependencies
): Promise<{ host: '127.0.0.1'; port: number }> {
  if (isHostShuttingDown()) {
    throw new Error('browser_local_route_closed')
  }
  let route = routesByTargetId.get(targetId)
  if (!route) {
    const resolved = dependencies ?? (await defaultDependencies())
    if (isHostShuttingDown()) {
      throw new Error('browser_local_route_closed')
    }
    route = new LocalSshBrowserRoute(targetId, resolved)
    routesByTargetId.set(targetId, route)
  }
  try {
    const address = await route.listen()
    if (isHostShuttingDown()) {
      throw new Error('browser_local_route_closed')
    }
    return { host: '127.0.0.1', port: address.port }
  } catch (error) {
    const quitting = isHostShuttingDown()
    // Keep a terminally closed route registered until the named quit join has captured its close.
    if (!quitting && routesByTargetId.get(targetId) === route) {
      routesByTargetId.delete(targetId)
    }
    const closing = route.close()
    if (quitting) {
      await closing
      throw new Error('browser_local_route_closed', { cause: error })
    }
    void closing.catch(() => {})
    throw error
  }
}

export async function probeLocalSshBrowserRouteForwarding(
  targetId: string
): Promise<'ok' | 'forwarding-blocked' | 'ssh-unavailable'> {
  const route = routesByTargetId.get(targetId)
  if (!route) {
    return 'ssh-unavailable'
  }
  return route.probeForwarding()
}

export async function closeLocalSshBrowserRouteForTarget(targetId: string): Promise<void> {
  const route = routesByTargetId.get(targetId)
  if (!route) {
    return
  }
  routesByTargetId.delete(targetId)
  await route.close()
}

export async function closeAllLocalSshBrowserRoutes(): Promise<void> {
  const routes = [...routesByTargetId.values()]
  routesByTargetId.clear()
  const results = await Promise.allSettled(routes.map((route) => route.close()))
  const failures = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : []
  )
  if (failures.length) {
    throw new AggregateError(failures, 'Browser SSH routes failed to close')
  }
}
