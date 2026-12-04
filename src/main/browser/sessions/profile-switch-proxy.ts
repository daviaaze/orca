import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import { defaultProxySession } from '../../network/electron-default-proxy-session'
import {
  applyElectronProxySettings,
  awaitProxySessionApplication
} from '../../network/proxy-settings'

/** No default session means no app-wide mutation; otherwise both policy and readiness must be proven. */
export async function applyProfileSwitchProxy(
  settings: NetworkProxySettings,
  beforeApply?: () => void
): Promise<boolean> {
  const target = defaultProxySession()
  if (!target) {
    return true
  }
  beforeApply?.()
  const result = await applyElectronProxySettings(settings, { proxySession: target })
  if (result.source === 'invalid-settings' || result.source === 'invalid-env') {
    return false
  }
  return awaitProxySessionApplication(target)
}
