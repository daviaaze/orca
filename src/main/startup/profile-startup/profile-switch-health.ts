import { getProfileUIWindows } from './profile-ui-windows'
import { ORCA_PROFILE_BROWSER_PAUSED_CHANGED_CHANNEL } from '../../../shared/orca-profiles/profile-action-result'

let browserRestartRequired = false

export function readProfileBrowserRestartRequired(): boolean {
  return browserRestartRequired
}

export function clearProfileBrowserRestartAfterRecovery(): void {
  browserRestartRequired = false
  broadcastBrowserRestartState()
}

export function requireProfileBrowserRestart(): void {
  browserRestartRequired = true
  broadcastBrowserRestartState()
}

function broadcastBrowserRestartState(): void {
  for (const window of getProfileUIWindows()) {
    try {
      if (!window.webContents.isDestroyed()) {
        window.webContents.send(ORCA_PROFILE_BROWSER_PAUSED_CHANGED_CHANNEL, browserRestartRequired)
      }
    } catch (error) {
      console.warn('[profiles] Browser restart notice delivery failed:', error)
    }
  }
}
