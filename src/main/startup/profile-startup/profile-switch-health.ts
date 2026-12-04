import { getProfileUIWindows } from './profile-ui-windows'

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
        window.webContents.send('orcaProfiles:browserRestartRequired')
      }
    } catch (error) {
      console.warn('[profiles] Browser restart notice delivery failed:', error)
    }
  }
}
