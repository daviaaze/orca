import { ipcRenderer } from 'electron'
import { invokeProfileRequest } from '../../renderer/profile-requests'
import type { PreloadApi } from '../../api-types'
import {
  ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL,
  ORCA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL,
  type OrcaCloudSignInProgress,
  type OrcaProfileListResult,
  type SwitchOrcaProfileResult,
  type TransferOrcaProfileProjectResult
} from '../../../shared/orca-profiles/orca-profiles'
import { prepareAndInvokeAppRestart } from '../../renderer/restart/renderer-restart-wiring'
import { awaitBeforeUnloadCheckpoint } from '../../renderer/renderer-runtime'

export const orcaProfilesApi = {
  list: () => invokeProfileRequest('orcaProfiles:list'),
  authStatus: () => invokeProfileRequest('orcaProfiles:authStatus'),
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
  createLocal: (args) => invokeProfileRequest('orcaProfiles:createLocal', args),
  createCloudLinked: (args) => invokeProfileRequest('orcaProfiles:createCloudLinked', args),
  switchProfile: (args) =>
    prepareAndInvokeAppRestart(
      window,
      (): Promise<SwitchOrcaProfileResult> => invokeProfileRequest('orcaProfiles:switch', args),
      awaitBeforeUnloadCheckpoint,
      (result) => result.status === 'relaunching'
    ),
  transferProject: async (args) => {
    const invoke = (): Promise<TransferOrcaProfileProjectResult> =>
      invokeProfileRequest('orcaProfiles:transferProject', args)
    if (args.mode !== 'move') {
      return invoke()
    }
    const current: OrcaProfileListResult = await invokeProfileRequest('orcaProfiles:list')
    if (args.sourceProfileId !== current.activeProfileId) {
      return invoke()
    }
    return prepareAndInvokeAppRestart(
      window,
      invoke,
      awaitBeforeUnloadCheckpoint,
      (result) => result.status === 'transferred' && result.willRelaunch === true
    )
  },
  findProjectProfiles: (args) => invokeProfileRequest('orcaProfiles:findProjectProfiles', args),
  connectCurrent: () => invokeProfileRequest('orcaProfiles:connectCurrent'),
  signInProgress: () => invokeProfileRequest('orcaProfiles:signInProgress'),
  cancelSignIn: () => invokeProfileRequest('orcaProfiles:cancelSignIn'),
  refreshAuth: () => invokeProfileRequest('orcaProfiles:refreshAuth'),
  signOutCurrent: () => invokeProfileRequest('orcaProfiles:signOutCurrent'),
  selectOrg: (args) => invokeProfileRequest('orcaProfiles:selectOrg', args),
  orgMembersList: (args) => invokeProfileRequest('orcaProfiles:orgMembersList', args),
  orgMemberInvite: (args) => invokeProfileRequest('orcaProfiles:orgMemberInvite', args),
  orgInviteRevoke: (args) => invokeProfileRequest('orcaProfiles:orgInviteRevoke', args),
  orgMemberChangeRole: (args) => invokeProfileRequest('orcaProfiles:orgMemberChangeRole', args),
  orgMemberRemove: (args) => invokeProfileRequest('orcaProfiles:orgMemberRemove', args),
  openCloudConsole: (args) => invokeProfileRequest('orcaProfiles:openCloudConsole', args)
} satisfies PreloadApi['orcaProfiles']
