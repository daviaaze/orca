import {
  isBrowserSitePermissionKey,
  isValidBrowserSitePermissionDecision,
  type BrowserSitePermissionDecision,
  type BrowserSitePermissionEntry,
  type BrowserSitePermissionKey
} from '../../../../shared/browser/site-settings/browser-site-permission'
import { createBrowserProfileSiteStore } from '../browser-profile-site-store'
import type { BrowserSitePermissionMemory } from './browser-site-permission-memory'

export const BROWSER_SITE_PERMISSIONS_FILE_NAME = 'browser-site-permissions.json'

type SiteDecisions = BrowserSitePermissionEntry['decisions']

function parseSiteDecisions(value: unknown): SiteDecisions | null {
  const decisions: SiteDecisions = {}
  if (value && typeof value === 'object') {
    for (const [permission, decision] of Object.entries(value)) {
      if (
        isBrowserSitePermissionKey(permission) &&
        isValidBrowserSitePermissionDecision(permission, decision)
      ) {
        decisions[permission] = decision
      }
    }
  }
  return Object.keys(decisions).length > 0 ? decisions : null
}

const store = createBrowserProfileSiteStore({
  fileName: BROWSER_SITE_PERMISSIONS_FILE_NAME,
  description: 'site permissions',
  parseEntry: parseSiteDecisions
})

export function configureBrowserSitePermissionStore(profileDirectory: string): void {
  store.configure(profileDirectory)
}

export function getBrowserSitePermissionDecision(
  profileId: string,
  origin: string,
  permission: BrowserSitePermissionKey
): BrowserSitePermissionDecision | undefined {
  return store.get(profileId, origin)?.[permission]
}

/** Pending prompts keep the file that owned their request, even after a profile cutover. */
export function captureBrowserSitePermissionMemory(
  profileId: string,
  profileDirectory?: string
): BrowserSitePermissionMemory {
  const captured = store.capture(profileDirectory)
  return {
    get: (origin, permission) => captured.get(profileId, origin)?.[permission],
    set: (origin, permissions, decision) =>
      updateDecisions(captured, profileId, origin, permissions, decision)
  }
}

/** Null forgets the answer, so the site is asked again. */
export function setBrowserSitePermissionDecisions(
  profileId: string,
  origin: string,
  permissions: readonly BrowserSitePermissionKey[],
  decision: BrowserSitePermissionDecision | null
): void {
  updateDecisions(store, profileId, origin, permissions, decision)
}

function updateDecisions(
  target: Pick<typeof store, 'get' | 'set'>,
  profileId: string,
  origin: string,
  permissions: readonly BrowserSitePermissionKey[],
  decision: BrowserSitePermissionDecision | null
): void {
  const current = target.get(profileId, origin)
  // Coalesced prompts settle once per waiting request; skip the durable write when nothing changes.
  if (permissions.every((permission) => (current?.[permission] ?? null) === decision)) {
    return
  }
  const decisions = { ...current }
  for (const permission of permissions) {
    if (decision) {
      decisions[permission] = decision
    } else {
      delete decisions[permission]
    }
  }
  target.set(profileId, origin, Object.keys(decisions).length > 0 ? decisions : null)
}

export function listBrowserSitePermissions(profileId: string): BrowserSitePermissionEntry[] {
  return store.list(profileId).map(([origin, decisions]) => ({ origin, decisions }))
}

export function forgetBrowserSitePermissions(profileId: string): void {
  store.forget(profileId)
}
