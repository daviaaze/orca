import { browserSessionRegistry } from './profiles/browser-session-registry'
import { app } from 'electron'
import { isHiddenHelperContents } from '../hidden-helper-window'
import {
  browserProfileOwnsSession,
  browserProfileSessionAllowed,
  publishBrowserProfileAdmission,
  trackBrowserProfileWork
} from './browser-profile-admission'
import type { BrowserSessionRegistryProfileOptions } from './profiles/browser-session-registry'
// Initialize route registries and ownership probes before profile startup.
import { browserRouteSessionRegistry } from '../routing/sessions/browser-route-session-runtime'
import { localSshBrowserPartitionForSession } from '../routing/local-host-partitions/local-ssh-browser-partitions'
import { setBrowserSessionClassifier } from '../../host/electron-app-environment'
import { configureBrowserRoutePartitionBindingsForOrcaProfile } from '../routing/partitions/browser-route-partition-binding-runtime'
import { configureBrowserSitePermissionStore } from '../site-settings/permissions/browser-site-permission-store'
import { configureBrowserSiteDisplayStore } from '../site-settings/display/browser-site-display-store'
import { configureBrowserExtensionProfileDataDirectory } from '../extensions/profile-storage/browser-extension-profile-data-directory'
import { configurePairedRuntimeBrowserClientHostsForOrcaProfile } from '../client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { configureBrowserPasswordVaults } from '../../browser-passwords/browser-password-vault-directory'
import { configureBrowserSessionCookieSnapshots } from '../cookies/session-restore/browser-session-cookie-snapshot-file'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { listenForBrowserPasskeyRequests } from '../webauthn/browser-passkey-requests'
import { cancelBrowserWebAuthnAccountRequests } from '../webauthn/browser-webauthn-account-picker'
import { browserManager } from '../guest-lifecycle/manager/browser-manager'
import { listenForBrowserSystemDialogs } from '../guest-lifecycle/prompts/browser-system-dialogs'
import { listenForBrowserGuestPageVisibility } from '../guest-lifecycle/visibility/browser-guest-page-visibility'
import { ensureLocalBrowserWebRtcGuard } from '../network/egress/local-browser-webrtc-policy'

let initialized = false
let profilesRead = false
let configuredProfile: BrowserSessionRegistryProfileOptions | null = null
const materializedProfiles = new Set<string>()

export function browserSessionProfileConfiguration(): BrowserSessionRegistryProfileOptions | null {
  return configuredProfile
}

export function browserProfileWasMaterialized(profileId: string): boolean {
  return materializedProfiles.has(profileId)
}

export function markBrowserProfileMaterialized(profileId: string): void {
  materializedProfiles.add(profileId)
}

/** Synchronous ownership publication; process-wide listeners are never reinstalled. */
export function publishBrowserSessionProfile(options: BrowserSessionRegistryProfileOptions): void {
  configureBrowserSitePermissionStore(options.profileDirectory)
  configureBrowserSiteDisplayStore(options.profileDirectory)
  configureBrowserExtensionProfileDataDirectory(options.profileDirectory)
  configureBrowserPasswordVaults(options.profileDirectory)
  configureBrowserSessionCookieSnapshots(options.profileDirectory)
  configureBrowserRoutePartitionBindingsForOrcaProfile(options)
  configurePairedRuntimeBrowserClientHostsForOrcaProfile(options)
  configuredProfile = options
  profilesRead = true
  publishBrowserProfileAdmission(options.orcaProfileId)
}

export async function initializeBrowserSessionsForApp(
  activeProfile?: BrowserSessionRegistryProfileOptions & {
    listLocalSshTargetIds?: () => string[]
  }
): Promise<void> {
  if (initialized) {
    return
  }
  listenForBrowserPasskeyRequests({
    resolveRendererContext: (guestId) => browserManager.getRendererContextForGuest(guestId),
    onCancelPage: cancelBrowserWebAuthnAccountRequests
  })
  listenForBrowserSystemDialogs()
  listenForBrowserGuestPageVisibility()
  ensureLocalBrowserWebRtcGuard()
  app.on('web-contents-created', (_event, contents) => {
    if (
      browserProfileOwnsSession(contents.session) &&
      !browserProfileSessionAllowed(contents.session) &&
      !isHiddenHelperContents(contents)
    ) {
      contents.close({ waitForBeforeUnload: false })
    }
  })

  if (activeProfile) {
    publishBrowserSessionProfile(activeProfile)
    browserSessionRegistry.configureForOrcaProfile(activeProfile)
    const targetIds = activeProfile.listLocalSshTargetIds?.()
    void trackBrowserProfileWork(
      import('../routing/partitions/browser-route-partition-storage-runtime')
        .then(({ collectOrphanedBrowserRoutePartitionStorage }) =>
          collectOrphanedBrowserRoutePartitionStorage(targetIds ? () => targetIds : undefined)
        )
        .catch((error) => {
          console.warn('[browser-route-partition] orphan collection failed:', error)
        })
    )
  }

  // Replay cookies before Chromium opens the live DB via session.fromPartition.
  await browserSessionRegistry.applyPendingCookieImport()
  profilesRead = browserSessionRegistry.initializeBrowserSessionsFromPersistedState()
  if (activeProfile) {
    markBrowserProfileMaterialized(activeProfile.orcaProfileId)
  }
  setBrowserSessionClassifier(
    (candidate) =>
      browserSessionRegistry.profileIdForSession(candidate) !== null ||
      browserRouteSessionRegistry.getPartitionForSession(candidate) !== null ||
      localSshBrowserPartitionForSession(candidate) !== null
  )
  initialized = true
}

/** Whether a partition may be opened: before this, opening one would skip a pending cookie import. */
export function browserSessionsInitialized(): boolean {
  return initialized
}

/** Whether startup read the saved browser profiles; after a failed read a missing profile may not be deleted. */
export function browserSessionProfilesReadAtStartup(): boolean {
  return profilesRead
}

/** Restored tabs must load through their proxy and signed in. Extensions start with each profile's first page. */
export async function whenBrowserSessionsReadyForRestoredTabs(): Promise<void> {
  const profiles = browserSessionRegistry.listProfiles()
  const [{ restoreBrowserSessionCookies }, { awaitBrowserSessionProxies }] = await Promise.all([
    import('../cookies/session-restore/browser-session-cookie-restore'),
    import('./proxy/browser-session-proxy')
  ])
  // Why bounded: a slow cookie restore never blocks launch. Cookie writes need no proxy.
  const cookiesRestored = withTimeout(
    trackBrowserProfileWork(restoreBrowserSessionCookies(profiles)),
    3_000,
    undefined
  )
  try {
    // Await proxy writes so first guest navigation cannot race them.
    await trackBrowserProfileWork(awaitBrowserSessionProxies(profiles))
  } catch {
    console.warn('[proxy] Failed to apply network proxy settings to browser sessions')
  }
  await cookiesRestored
}
