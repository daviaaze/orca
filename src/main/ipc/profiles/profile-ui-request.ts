import { getProfileUIWindows } from '../../startup/profile-startup/profile-ui-windows'

/** Only a registered Orca UI document, never a guest/subframe or retired sender, may observe/control a switch. */
export function isRegisteredProfileUiMainFrame(event: {
  sender: { mainFrame: unknown }
  senderFrame: unknown
}): boolean {
  if (!getProfileUIWindows().some((window) => window.webContents === event.sender)) {
    return false
  }
  return event.senderFrame != null && event.senderFrame === event.sender.mainFrame
}
