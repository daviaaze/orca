import { access } from 'node:fs/promises'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import {
  BrowserSessionRegistry,
  browserSessionRegistry,
  type BrowserSessionRegistryProfileOptions
} from './browser-session-registry'
import { didReadBrowserSessionMeta } from './browser-session-meta-store'

/** Reads/imports B privately; the returned publication is synchronous and changes no data on disk. */
export async function prepareBrowserSessionRegistryForOrcaProfile(
  options: BrowserSessionRegistryProfileOptions,
  alreadyMaterialized: boolean
): Promise<{ profiles: BrowserSessionProfile[]; publish: () => void }> {
  const prepared = new BrowserSessionRegistry()
  prepared.configureForOrcaProfile(options)
  const metadata = prepared.loadPersistedMeta()
  await assertMetadataReadable(prepared.metadataPath)
  if (alreadyMaterialized && Object.keys(metadata.pendingCookieImports).length > 0) {
    throw new Error('orca_browser_cookie_import_requires_restart')
  }
  if (!alreadyMaterialized) {
    await prepared.applyPendingCookieImport()
  }
  if (!prepared.hydrateFromPersisted(metadata.profiles, false)) {
    throw new Error('orca_browser_profile_metadata_invalid')
  }
  return {
    profiles: prepared.listProfiles(),
    publish: () => browserSessionRegistry.publishPrepared(prepared)
  }
}

async function assertMetadataReadable(path: string): Promise<void> {
  if (didReadBrowserSessionMeta(path)) {
    return
  }
  try {
    await access(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return
    }
    throw new Error('orca_browser_profile_metadata_unreadable', { cause: error })
  }
  throw new Error('orca_browser_profile_metadata_unreadable')
}
