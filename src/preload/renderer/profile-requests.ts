import { ipcRenderer } from 'electron'
import type { ProfileContextOwner } from '../../shared/orca-profiles/profile-context-owner'

// Captured once before hydration; never reacquire an active owner after an await or navigation.
const profileDocumentOwner: ProfileContextOwner | null =
  ipcRenderer.sendSync('profiles:document-owner')

export const invokeProfileRequest: typeof ipcRenderer.invoke = (channel, ...args) =>
  ipcRenderer.invoke(channel, profileDocumentOwner, ...args)

export const sendSyncProfileRequest: typeof ipcRenderer.sendSync = (channel, ...args) =>
  ipcRenderer.sendSync(channel, profileDocumentOwner, ...args)
