import { ipcRenderer } from 'electron'
import { ORCA_PROFILE_BROWSER_PAUSED_CHANGED_CHANNEL } from '../../../shared/orca-profiles/profile-action-result'
import type { PreloadApi } from '../../api-types'
import {
  ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL,
  ORCA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL,
  ORCA_PROFILE_SWITCHED_CHANNEL,
  type OrcaCloudSignInProgress,
  type OrcaProfileListResult,
  type TransferOrcaProfileProjectResult
} from '../../../shared/orca-profiles/orca-profiles'
import { prepareAndInvokeAppRestart } from '../../renderer/restart/renderer-restart-wiring'
import { awaitBeforeUnloadCheckpoint } from '../../renderer/renderer-runtime'
import { rendererProfileSessionOwner } from '../../renderer/profile-session-writes'
import type {
  OrcaProfileSwitchProgress,
  SwitchOrcaProfileResult
} from '../../../shared/orca-profiles/profile-action-result'
import { holdProfileCheckpointPurpose } from '../../../shared/orca-profiles/profile-checkpoint-purpose'
import { createNonSecureContextUuid } from '../../../shared/identifiers/non-secure-context-uuid'

export const orcaProfilesApi = {
  initialManagedDevice:
    rendererProfileSessionOwner.managedDevice || process.argv.includes('--orca-managed-device'),
  list: () => ipcRenderer.invoke('orcaProfiles:list'),
  authStatus: () => ipcRenderer.invoke('orcaProfiles:authStatus'),
  onAuthStatusChanged: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    ipcRenderer.on(ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL, listener)
  },
  onSignInProgressChanged: (
    callback: (progress: OrcaCloudSignInProgress | null) => void
  ): (() => void) => {
    const listener = (_event: unknown, progress: OrcaCloudSignInProgress | null): void =>
      callback(progress)
    ipcRenderer.on(ORCA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(ORCA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL, listener)
  },
  createLocal: (args) => ipcRenderer.invoke('orcaProfiles:createLocal', args),
  createCloudLinked: (args) => ipcRenderer.invoke('orcaProfiles:createCloudLinked', args),
  renameProfile: (args) => ipcRenderer.invoke('orcaProfiles:rename', args),
  deleteProfile: (args) => ipcRenderer.invoke('orcaProfiles:delete', args),
  switchProfile: (args): Promise<SwitchOrcaProfileResult> =>
    ipcRenderer.invoke('orcaProfiles:switch', args),
  cancelSwitch: (profileId, requestId) =>
    ipcRenderer.invoke('orcaProfiles:cancelSwitch', { profileId, requestId }),
  switchProgress: () => ipcRenderer.invoke('orcaProfiles:switchProgress'),
  onSwitchProgress: (
    callback: (progress: OrcaProfileSwitchProgress | null) => void
  ): (() => void) => {
    const listener = (_event: unknown, progress: OrcaProfileSwitchProgress | null): void =>
      callback(progress)
    ipcRenderer.on('orcaProfiles:switchProgress', listener)
    return () => ipcRenderer.removeListener('orcaProfiles:switchProgress', listener)
  },
  onBrowserPausedChanged: (callback: (paused: boolean) => void): (() => void) => {
    const listener = (_event: unknown, paused: boolean): void => callback(paused)
    ipcRenderer.on(ORCA_PROFILE_BROWSER_PAUSED_CHANGED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(ORCA_PROFILE_BROWSER_PAUSED_CHANGED_CHANNEL, listener)
  },
  resolveBrowserBlocker: (id, action, targetProfileId) =>
    ipcRenderer.invoke('orcaProfiles:resolveBrowserBlocker', { id, action, targetProfileId }),
  onProfileSwitched: (callback: (warning?: boolean) => void): (() => void) => {
    const listener = (_event: unknown, warning: unknown): void => callback(warning === true)
    ipcRenderer.on(ORCA_PROFILE_SWITCHED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(ORCA_PROFILE_SWITCHED_CHANNEL, listener)
  },
  transferProject: async (args) => {
    const invoke = (): Promise<TransferOrcaProfileProjectResult> =>
      ipcRenderer.invoke('orcaProfiles:transferProject', args)
    if (args.mode !== 'move') {
      return invoke()
    }
    const current: OrcaProfileListResult = await ipcRenderer.invoke('orcaProfiles:list')
    if (args.sourceProfileId !== current.activeProfileId) {
      return invoke()
    }
    const releasePurpose = holdProfileCheckpointPurpose(
      createNonSecureContextUuid(),
      'profile-transfer'
    )
    try {
      return await prepareAndInvokeAppRestart(
        window,
        invoke,
        awaitBeforeUnloadCheckpoint,
        (result) => result.status === 'transferred' && result.willRelaunch === true
      )
    } finally {
      releasePurpose()
    }
  },
  findProjectProfiles: (args) => ipcRenderer.invoke('orcaProfiles:findProjectProfiles', args),
  connectCurrent: () => ipcRenderer.invoke('orcaProfiles:connectCurrent'),
  signInProgress: () => ipcRenderer.invoke('orcaProfiles:signInProgress'),
  cancelSignIn: () => ipcRenderer.invoke('orcaProfiles:cancelSignIn'),
  refreshAuth: () => ipcRenderer.invoke('orcaProfiles:refreshAuth'),
  signOutCurrent: () => ipcRenderer.invoke('orcaProfiles:signOutCurrent'),
  selectOrg: (args) => ipcRenderer.invoke('orcaProfiles:selectOrg', args),
  orgMembersList: (args) => ipcRenderer.invoke('orcaProfiles:orgMembersList', args),
  orgMemberInvite: (args) => ipcRenderer.invoke('orcaProfiles:orgMemberInvite', args),
  orgInviteRevoke: (args) => ipcRenderer.invoke('orcaProfiles:orgInviteRevoke', args),
  orgMemberChangeRole: (args) => ipcRenderer.invoke('orcaProfiles:orgMemberChangeRole', args),
  orgMemberRemove: (args) => ipcRenderer.invoke('orcaProfiles:orgMemberRemove', args),
  openCloudConsole: (args) => ipcRenderer.invoke('orcaProfiles:openCloudConsole', args),
  accountDeletionPreview: () => ipcRenderer.invoke('orcaProfiles:accountDeletionPreview'),
  accountDeletionStart: (args) => ipcRenderer.invoke('orcaProfiles:accountDeletionStart', args)
} satisfies PreloadApi['orcaProfiles']
