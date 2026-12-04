import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { AppState } from '../../types'
import type { OrcaProfilesSlice } from './create-orca-profiles-slice'
import { beginOrcaProfileFailureScope } from './orca-profile-failure-scope'

export type OrcaProfileActionState = Pick<
  AppState,
  | 'orcaProfileCreating'
  | 'activeOrcaProfileId'
  | 'orcaProfileSwitching'
  | 'orcaProfileFailure'
  | 'orcaProfileFailureOperation'
  | 'orcaProfileRetryTargetId'
  | 'orcaProfileFailureRequestId'
  | 'orcaProfileBrowserPaused'
  | 'orcaProfileBrowserPauseRevision'
  | 'orcaProfiles'
  | 'orcaProfileProgress'
  | 'fetchOrcaProfileAuthStatus'
>
type ProfileActions = Pick<
  OrcaProfilesSlice,
  | 'createLocalOrcaProfile'
  | 'renameOrcaProfile'
  | 'deleteOrcaProfile'
  | 'switchOrcaProfile'
  | 'transferOrcaProfileProject'
>

export function createOrcaProfileActionHandlers(
  set: (update: Partial<OrcaProfileActionState>) => void,
  get: () => OrcaProfileActionState
): ProfileActions {
  return {
    createLocalOrcaProfile: async (name) => {
      if (get().orcaProfileCreating) {
        return null
      }
      const scope = beginOrcaProfileFailureScope(set, get, 'create')
      set({ orcaProfileCreating: true })
      try {
        const state = await window.api.orcaProfiles.createLocal({ name })
        if ('status' in state) {
          scope.publish(state)
          return null
        }
        set({ activeOrcaProfileId: state.activeProfileId, orcaProfiles: state.profiles })
        void get().fetchOrcaProfileAuthStatus()
        return state.profile
      } catch (err) {
        console.error('Failed to create Orca profile:', err)
        scope.publish({ status: 'refused', code: 'unknown_profile_error' })
        return null
      } finally {
        set({ orcaProfileCreating: false })
      }
    },
    renameOrcaProfile: async (profileId, name) => {
      const scope = beginOrcaProfileFailureScope(set, get, 'rename', profileId)
      try {
        const state = await window.api.orcaProfiles.renameProfile({ profileId, name })
        if ('status' in state) {
          scope.publish(state)
          return false
        }
        set({ activeOrcaProfileId: state.activeProfileId, orcaProfiles: state.profiles })
        return true
      } catch (err) {
        console.error('Failed to rename Orca profile:', err)
        scope.publish({ status: 'refused', code: 'unknown_profile_error' })
        return false
      }
    },
    deleteOrcaProfile: async (profileId) => {
      const scope = beginOrcaProfileFailureScope(set, get, 'delete', profileId)
      try {
        const state = await window.api.orcaProfiles.deleteProfile({ profileId })
        if ('status' in state) {
          scope.publish(state)
          return false
        }
        set({ activeOrcaProfileId: state.activeProfileId, orcaProfiles: state.profiles })
        return true
      } catch (err) {
        console.error('Failed to delete Orca profile:', err)
        scope.publish({ status: 'refused', code: 'unknown_profile_error' })
        return false
      }
    },
    switchOrcaProfile: async (profileId) => {
      if (!profileId || profileId === get().activeOrcaProfileId) {
        return { status: 'already-active' }
      }
      if (get().orcaProfileSwitching) {
        return null
      }
      const scope = beginOrcaProfileFailureScope(set, get, 'switch', profileId)
      set({ orcaProfileSwitching: true })
      let relaunching = false
      try {
        const result = await window.api.orcaProfiles.switchProfile({
          profileId,
          operationId: scope.requestId
        })
        if (result.status === 'refused') {
          scope.publish(result)
        }
        relaunching = result.status === 'relaunching'
        return result
      } catch (err) {
        console.error('Failed to switch Orca profile:', err)
        scope.publish({ status: 'refused', code: 'unknown_profile_error' })
        return null
      } finally {
        const state = get()
        const progress = state.orcaProfileProgress
        if (
          !relaunching &&
          (scope.current() || state.orcaProfileFailureOperation !== 'switch') &&
          (!progress || (progress.operationId === scope.requestId && progress.phase !== 'recovery'))
        ) {
          set({ orcaProfileSwitching: false })
        }
      }
    },
    transferOrcaProfileProject: async (args) => {
      const scope = beginOrcaProfileFailureScope(set, get, 'transfer', args.targetProfileId)
      try {
        const result = await window.api.orcaProfiles.transferProject(args)
        if (result.status === 'refused') {
          scope.publish(result)
        }
        if (result.status === 'duplicate-target' && scope.current()) {
          toast.error(
            translate('profileUx.transferDuplicate', 'Project already exists in that profile')
          )
        }
        if (result.status === 'transferred' && result.willRelaunch) {
          set({ orcaProfileSwitching: true })
        }
        return result
      } catch (err) {
        console.error('Failed to transfer Orca profile project:', err)
        scope.publish({ status: 'refused', code: 'unknown_profile_error' })
        return null
      }
    }
  }
}
