import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext, RpcRequest } from '../core'
import { recordRuntimeFeatureInteraction } from './runtime-feature-interaction'

type BrowserRpcRouteResult = { handled: false } | { handled: true; result: unknown }

export async function routeBrowserRpc(
  runtime: OrcaRuntimeService,
  request: RpcRequest,
  params: unknown,
  context: RpcContext
): Promise<BrowserRpcRouteResult> {
  // Runtime test hosts may omit client-hosted browser routing.
  const clientHosted: BrowserRpcRouteResult = await (runtime.routeClientHostedBrowserRpc?.(
    request.method,
    params,
    context.caller
  ) ?? { handled: false })
  if (clientHosted.handled) {
    recordRuntimeFeatureInteraction(
      runtime,
      request.method,
      clientHosted.result,
      undefined,
      request.params
    )
    return clientHosted
  }
  return (
    runtime.routeDesktopBrowserBridgeRpc?.(request.method, params, context) ?? { handled: false }
  )
}
