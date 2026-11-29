import { runBrowserProfileStream } from '../../../browser/sessions/browser-profile-admission'
import type { RpcDispatchStreamingOptions } from './dispatcher-stream-options'

export function isBrowserProfileRpcMethod(method: string): boolean {
  return method.startsWith('browser') || method.startsWith('network.browser')
}

/** Lazy loading/readiness is outgoing work too; it cannot be admitted anew under B. */
export async function runBrowserRpcAdmission<T>(
  method: string,
  options: RpcDispatchStreamingOptions | undefined,
  invoke: (options: RpcDispatchStreamingOptions | undefined) => Promise<T>,
  rejected: (error: unknown) => T | Promise<T>
): Promise<T> {
  if (!isBrowserProfileRpcMethod(method)) {
    return invoke(options)
  }
  try {
    return await runBrowserProfileStream(
      (signal) => invoke({ ...options, signal }),
      options?.signal
    )
  } catch (error) {
    return rejected(error)
  }
}
