import { ipcMain } from 'electron'
import { runProfileOperation } from '../persistence/loading-store/profile-operation-admission'

/** Install before the first handler, so eager, lazy and runtime-dispatched invokes share admission. */
export function installProfileIpcAdmission(): void {
  const register = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) => {
    // Preserve the three existing operation-specific admission exceptions.
    // Cancel/progress only control or observe the active in-memory switch, without store/browser work;
    // their handlers require a registered UI main frame and Cancel also requires its request token.
    if (
      channel === 'orcaProfiles:switch' ||
      channel === 'orcaProfiles:transferProject' ||
      channel === 'orcaProfiles:delete' ||
      channel === 'orcaProfiles:cancelSwitch' ||
      channel === 'orcaProfiles:switchProgress'
    ) {
      register(channel, listener)
      return
    }
    register(channel, (event, ...args) =>
      runProfileOperation(
        () => listener(event, ...args),
        channel.startsWith('browser') ? 'browser' : 'profile'
      )
    )
  }
}
