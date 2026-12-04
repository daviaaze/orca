import { getProfileUIWindows } from './profile-ui-windows'

let browserRestartRequired = false

export function readProfileBrowserRestartRequired(): boolean {
  return browserRestartRequired
}

export function requireProfileBrowserRestart(): void {
  browserRestartRequired = true
  for (const window of getProfileUIWindows()) {
    if (!window.webContents.isDestroyed())
      window.webContents.send('orcaProfiles:browserRestartRequired')
  }
}
