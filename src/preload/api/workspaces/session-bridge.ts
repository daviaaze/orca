import { invokeProfileRequest } from '../../renderer/profile-requests'
import type { PreloadApi } from '../../api-types'

export const sessionApi = {
  get: (hostId) => invokeProfileRequest('session:get', hostId),
  listHostIds: () => invokeProfileRequest('session:list-host-ids'),
  set: (args, hostId, options) => invokeProfileRequest('session:set', args, hostId, options),
  patch: (args, hostId) => invokeProfileRequest('session:patch', args, hostId),
  patchEntries: (args, hostId, relays) =>
    invokeProfileRequest('session:patch-entries', args, hostId, relays),
  desktopRelaysVersion: () => invokeProfileRequest('session:desktop-relays-version'),
  applyDesktopRelays: (args) => invokeProfileRequest('session:apply-desktop-relays', args),
  closeTerminalSurface: (args) => invokeProfileRequest('session:close-terminal-surface', args),
  flush: () => invokeProfileRequest('session:flush'),
  readTerminalScrollback: (args) => invokeProfileRequest('session:read-terminal-scrollback', args)
} satisfies PreloadApi['session']
