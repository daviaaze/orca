import type { OrcaProfileRefusal } from '../../../shared/orca-profiles/profile-action-result'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { readProfileBrowserRestartRequired } from '../../startup/profile-startup/profile-switch-health'
import { ProfileMoveRecoveryRefusal } from '../../orca-profiles/project-transfer/profile-move-recovery-refusal'
import { mainProcessState as state } from '../../startup/main-process-state'
import { captureProfileStore } from '../../persistence/loading-store/store-swap'

export function profileActionBoundary(ipc: IpcHandleRegistrar): IpcHandleRegistrar {
  return {
    handle: (channel, listener) =>
      ipc.handle(channel, async (event, ...args) => {
        const ownerId = state.activeOrcaProfile?.profile.id
        const ownerStore = state.store ? captureProfileStore(state.store) : null
        try {
          return await listener(event, ...args)
        } catch (error) {
          console.warn(`[profiles] ${channel} refused:`, error)
          if (
            ![
              'orcaProfiles:createLocal',
              'orcaProfiles:switch',
              'orcaProfiles:transferProject',
              'orcaProfiles:rename',
              'orcaProfiles:resolveBrowserBlocker',
              'orcaProfiles:delete'
            ].includes(channel)
          ) {
            throw error
          }
          const refusal = profileActionRefusal(error)
          if (
            refusal.code === 'orca_browser_profile_switch_protected_state' ||
            (channel === 'orcaProfiles:resolveBrowserBlocker' &&
              refusal.code === 'orca_profile_persistence_timeout')
          ) {
            // Persistence-only startup must not instantiate Electron's guest singleton graph.
            const { profileBrowserBlockerPages } = await import('./profile-browser-blockers')
            const raw = args[0]
            const targetProfileId =
              raw && typeof raw === 'object'
                ? 'profileId' in raw && typeof raw.profileId === 'string'
                  ? raw.profileId
                  : 'targetProfileId' in raw && typeof raw.targetProfileId === 'string'
                    ? raw.targetProfileId
                    : ''
                : ''
            refusal.pages = profileBrowserBlockerPages(event.sender, {
              profileId: ownerId,
              store: ownerStore,
              targetProfileId
            })
          }
          return refusal
        }
      })
  }
}

export function profileActionRefusal(error: unknown): OrcaProfileRefusal {
  const message = error instanceof Error ? error.message : ''
  let code = /^[a-z][a-z0-9_-]{0,100}$/.test(message) ? message : 'unknown_profile_error'
  if (message.startsWith('orca_browser_profile_switch_protected_state:')) {
    code = 'orca_browser_profile_switch_protected_state'
  } else if (
    message.startsWith('Profile move ') ||
    message === 'profile_move_recovery_requires_source_maintenance'
  ) {
    code = 'profile_move_incomplete'
  }
  return {
    status: 'refused',
    code,
    browserPaused: readProfileBrowserRestartRequired(),
    projectName: error instanceof ProfileMoveRecoveryRefusal ? error.projectName : undefined
  }
}
