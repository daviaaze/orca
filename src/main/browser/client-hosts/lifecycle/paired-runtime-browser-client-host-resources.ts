import { app } from 'electron'
import { createHash } from 'node:crypto'
import path from 'node:path'
import type { BrowserClientHostLeaseAuthority } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { BrowserClientNetworkRouteRegistry } from '../../network/client-routes/browser-client-network-route-registry'
import { PairedRuntimeBrowserNetworkRoute } from '../../network/execution-routes/paired-runtime-browser-network-route'

export function createPairedRuntimeBrowserNetworkRoutes(options: {
  connection: PairedRuntimeConnection
  authority: BrowserClientHostLeaseAuthority
  authorityStorageKey: string
  onError: (error: Error) => void
  onUnavailable: (error: Error) => void
}): BrowserClientNetworkRouteRegistry {
  return new BrowserClientNetworkRouteRegistry({
    authority: options.authority,
    authorityStorageKey: options.authorityStorageKey,
    createRoute: (executionHost) =>
      new PairedRuntimeBrowserNetworkRoute({
        connection: options.connection,
        lease: options.authority,
        executionHost,
        executionHostRevision: executionHost.kind === 'native' ? executionHost.revision : 0,
        onError: options.onError,
        // Retire the host after bounded recovery fails so its pages cannot keep issuing doomed requests.
        onUnavailable: options.onUnavailable
      })
  })
}

export function browserClientFileStagingRoot(environmentId: string, orcaProfileId: string): string {
  const scope = createHash('sha256')
    .update(JSON.stringify([orcaProfileId, environmentId]))
    .digest('hex')
    .slice(0, 16)
  return path.join(app.getPath('temp'), 'orca-browser-file-channel', scope)
}

export function reportBrowserClientHostError(error: Error): void {
  console.warn('[browser-client-host] Client host unavailable:', error.message)
}
