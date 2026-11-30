import { ipcMain } from 'electron'
import { runProfileOperation } from '../persistence/loading-store/profile-operation-admission'

/** Install before the first handler, so eager, lazy and runtime-dispatched invokes share admission. */
export function installProfileIpcAdmission(): void {
  const register = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) => {
    // Exclusive operations own admission even while queued; tracking them would make cutover await itself.
    if (
      channel === 'orcaProfiles:switch' ||
      channel === 'orcaProfiles:transferProject' ||
      channel === 'orcaProfiles:delete'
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
