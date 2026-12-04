import type { OrcaProfileRefusal } from '../../../shared/orca-profiles/profile-action-result'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { readProfileBrowserRestartRequired } from '../../startup/profile-startup/profile-switch-health'

export function profileActionBoundary(ipc: IpcHandleRegistrar): IpcHandleRegistrar {
  return {
    handle: (channel, listener) =>
      ipc.handle(channel, async (event, ...args) => {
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
              'orcaProfiles:delete'
            ].includes(channel)
          )
            throw error
          const refusal = profileActionRefusal(error)
          if (refusal.code === 'orca_browser_profile_switch_protected_state') {
            // Persistence-only startup must not instantiate Electron's guest singleton graph.
            const { profileBrowserBlockerPages } = await import('./profile-browser-blockers')
            refusal.pages = profileBrowserBlockerPages(event.sender)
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
  } else if (message.startsWith('Profile move ')) {
    code = 'profile_move_incomplete'
  }
  return { status: 'refused', code, browserPaused: readProfileBrowserRestartRequired() }
}
