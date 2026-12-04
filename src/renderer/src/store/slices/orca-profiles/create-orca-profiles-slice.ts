import type { StateCreator } from 'zustand'
import type {
  OrcaCloudSignInProgress,
  OrcaProfileAuthStatus,
  OrcaProfileSummary,
  TransferOrcaProfileProjectArgs,
  TransferOrcaProfileProjectResult
} from '../../../../../shared/orca-profiles/orca-profiles'
import type { AppState } from '../../types'
import {
  createOrcaProfilesAuthActions,
  type OrcaProfilesAuthActions
} from './orca-profiles-auth-actions'

import type {
  OrcaProfileSwitchProgress,
  SwitchOrcaProfileResult
} from '../../../../../shared/orca-profiles/profile-action-result'
import { createOrcaProfileActionHandlers } from './orca-profile-action-handlers'
import {
  reconcileOrcaProfileBrowserFailure,
  type OrcaProfileFailureState
} from './orca-profile-failure-scope'
export type OrcaProfilesSlice = OrcaProfilesAuthActions &
  OrcaProfileFailureState & {
    orcaProfiles: OrcaProfileSummary[]
    activeOrcaProfileId: string | null
    orcaProfileAuthStatus: OrcaProfileAuthStatus | null
    orcaProfileSignInProgress: OrcaCloudSignInProgress | null
    orcaProfilesMultiProfileUi: boolean
    orcaProfilesLoading: boolean
    orcaProfileSwitching: boolean
    /** True from the moment a create starts until it settles; a second create is refused. */
    orcaProfileCreating: boolean
    /** Profiles this run has had open; deleting one of them needs a restart first. */
    orcaProfilesOpenedThisRun: string[]
    orcaProfileProgress: OrcaProfileSwitchProgress | null
    setOrcaProfileBrowserPaused: (paused: boolean) => void
    fetchOrcaProfiles: () => Promise<void>
    fetchOrcaProfileAuthStatus: () => Promise<OrcaProfileAuthStatus | null>
    createLocalOrcaProfile: (name?: string) => Promise<OrcaProfileSummary | null>
    renameOrcaProfile: (profileId: string, name: string) => Promise<boolean>
    deleteOrcaProfile: (profileId: string) => Promise<boolean>
    switchOrcaProfile: (profileId: string) => Promise<SwitchOrcaProfileResult | null>
    transferOrcaProfileProject: (
      args: TransferOrcaProfileProjectArgs
    ) => Promise<TransferOrcaProfileProjectResult | null>
  }

export const createOrcaProfilesSlice: StateCreator<AppState, [], [], OrcaProfilesSlice> = (
  set,
  get,
  api
) => ({
  orcaProfiles: [],
  activeOrcaProfileId: null,
  orcaProfileAuthStatus: null,
  orcaProfileSignInProgress: null,
  orcaProfilesMultiProfileUi: false,
  orcaProfilesLoading: false,
  orcaProfileSwitching: false,
  orcaProfileCreating: false,
  orcaProfilesOpenedThisRun: [],
  orcaProfileProgress: null,
  orcaProfileFailure: null,
  orcaProfileFailureOperation: null,
  orcaProfileFailureRequestId: null,
  orcaProfileRetryTargetId: null,
  orcaProfileBrowserPaused: false,
  orcaProfileBrowserPauseRevision: 0,

  setOrcaProfileBrowserPaused: (paused) => {
    const state = get()
    set({
      orcaProfileBrowserPaused: paused,
      orcaProfileBrowserPauseRevision: state.orcaProfileBrowserPauseRevision + 1,
      orcaProfileFailure: reconcileOrcaProfileBrowserFailure(state.orcaProfileFailure, paused)
    })
  },

  fetchOrcaProfiles: async () => {
    const browserPauseRevision = get().orcaProfileBrowserPauseRevision
    set({ orcaProfilesLoading: true })
    try {
      const [state, authStatus] = await Promise.all([
        window.api.orcaProfiles.list(),
        window.api.orcaProfiles.authStatus()
      ])
      set({
        activeOrcaProfileId: state.activeProfileId,
        orcaProfiles: state.profiles,
        orcaProfilesMultiProfileUi: state.multiProfileUi,
        orcaProfilesOpenedThisRun: state.openedThisRunProfileIds,
        ...(get().orcaProfileBrowserPauseRevision === browserPauseRevision
          ? { orcaProfileBrowserPaused: state.browserPaused === true }
          : {}),
        orcaProfileAuthStatus: authStatus,
        orcaProfilesLoading: false
      })
    } catch (err) {
      console.error('Failed to fetch Orca profiles:', err)
      set({ orcaProfilesLoading: false })
    }
  },

  fetchOrcaProfileAuthStatus: async () => {
    try {
      const authStatus = await window.api.orcaProfiles.authStatus()
      set({ orcaProfileAuthStatus: authStatus })
      return authStatus
    } catch (err) {
      console.error('Failed to fetch Orca profile auth status:', err)
      return null
    }
  },

  ...createOrcaProfilesAuthActions(set, get, api),
  ...createOrcaProfileActionHandlers(set, get)
})
