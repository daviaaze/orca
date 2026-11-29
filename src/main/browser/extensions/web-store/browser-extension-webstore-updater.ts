import { net } from 'electron'
import {
  browserProfileOperationsAllowed,
  runBrowserProfileOperation
} from '../../sessions/browser-profile-admission'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  hasBrowserExtensionWarnings,
  newBrowserExtensionWarnings
} from '../../../../shared/browser/extensions/browser-extension-permission-warnings'
import type { InstalledBrowserExtension } from '../../../../shared/browser/extensions/browser-extension-types'
import {
  forgetHeldBrowserExtensionUpdate,
  getHeldBrowserExtensionUpdate,
  holdBrowserExtensionUpdate
} from './browser-extension-held-updates'
import { requestBrowserExtensionInstallPrompt } from '../permissions/browser-extension-install-prompt'
import { getBrowserExtensionInstallStore } from '../installation/browser-extension-install-store'
import { isBrowserExtensionSupportEnabled } from '../browser-extension-support'
import { readBrowserExtensionIconDataUrl } from '../installation/browser-extension-manifest'
import {
  samePermissionSummary,
  summarizeManifestPermissions
} from '../permissions/browser-extension-permission-summary'
import { downloadWebStoreCrx } from './browser-extension-webstore-download'
import {
  compareExtensionVersions,
  parseOmahaUpdateResponse,
  type BrowserExtensionUpdate
} from './browser-extension-webstore-update-response'
import {
  commitStagedWebStoreExtension,
  discardStagedWebStoreExtension,
  stageWebStoreExtension,
  type StagedWebStoreExtension
} from '../installation/browser-extension-webstore-install'
import {
  isBrowserExtensionBusy,
  withBrowserExtensionLock
} from '../installation/browser-extension-mutation-lock'

/**
 * Background updates for store installs. Request shape follows electron-chrome-web-store's
 * updater (MIT, Samuel Maddock): Omaha 3.1 JSON without versions, compared locally.
 */

const UPDATE_CHECK_URL = 'https://update.googleapis.com/service/update2/json'
const FIRST_CHECK_DELAY_MS = 60_000
const CHECK_INTERVAL_MS = 5 * 60 * 60_000

function omahaPlatform(): string {
  return process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux'
}

async function fetchAvailableUpdates(
  extensions: InstalledBrowserExtension[]
): Promise<BrowserExtensionUpdate[]> {
  const chromeVersion = process.versions.chrome
  const response = await net.fetch(UPDATE_CHECK_URL, {
    method: 'POST',
    credentials: 'omit',
    headers: {
      'content-type': 'application/json',
      'X-Goog-Update-Interactivity': 'bg',
      'X-Goog-Update-AppId': extensions.map((extension) => extension.id).join(','),
      'X-Goog-Update-Updater': `chromiumcrx-${chromeVersion}`
    },
    body: JSON.stringify({
      request: {
        '@updater': 'chromiumcrx',
        acceptformat: 'crx3',
        app: extensions.map((extension) => ({ appid: extension.id, updatecheck: {} })),
        os: { platform: omahaPlatform(), arch: process.arch === 'ia32' ? 'x86' : process.arch },
        prodversion: chromeVersion,
        protocol: '3.1',
        requestid: `{${randomUUID()}}`,
        sessionid: `{${randomUUID()}}`
      }
    })
  })
  if (!response.ok) {
    throw new Error(`Update check failed (${response.status})`)
  }
  return parseOmahaUpdateResponse(
    await response.text(),
    new Map(extensions.map((extension) => [extension.id, extension.version]))
  )
}

async function installedAccess(
  extension: InstalledBrowserExtension
): Promise<ReturnType<typeof summarizeManifestPermissions>> {
  const raw = await readFile(join(extension.path, 'manifest.json'), 'utf8')
  return summarizeManifestPermissions(JSON.parse(raw.replace(/^﻿/, '')))
}

/** Downloads and stages the update; null (nothing staged) when it is not newer than what runs. */
async function stageUpdate(
  extension: InstalledBrowserExtension,
  update: Pick<BrowserExtensionUpdate, 'url' | 'sha256' | 'size'>
): Promise<StagedWebStoreExtension | null> {
  const crx = await downloadWebStoreCrx(extension.id, {
    url: update.url,
    sha256: update.sha256,
    size: update.size
  })
  const staged = await stageWebStoreExtension(crx)
  if (compareExtensionVersions(staged.version, extension.version) <= 0) {
    await discardStagedWebStoreExtension(staged)
    return null
  }
  return staged
}

// Why under the lock: the version this update replaces may have been removed or replaced since it was read.
function isStillInstalled(extension: InstalledBrowserExtension): boolean {
  return getBrowserExtensionInstallStore().get(extension.id)?.path === extension.path
}

async function applyUpdate(
  extension: InstalledBrowserExtension,
  update: BrowserExtensionUpdate
): Promise<void> {
  await withBrowserExtensionLock(extension.id, async () => {
    if (!isStillInstalled(extension)) {
      return
    }
    const granted = await installedAccess(extension)
    const staged = await stageUpdate(extension, update)
    if (!staged) {
      return
    }
    // Why hold: like Chrome, an update whose warnings grow waits for the user (Settings › Review access).
    const newWarnings = newBrowserExtensionWarnings(staged.access, granted)
    if (hasBrowserExtensionWarnings(newWarnings)) {
      await discardStagedWebStoreExtension(staged)
      holdBrowserExtensionUpdate(extension.id, {
        version: staged.version,
        url: update.url,
        sha256: update.sha256,
        size: update.size,
        access: staged.access,
        newWarnings
      })
      return
    }
    await commitStagedWebStoreExtension(staged, null)
    forgetHeldBrowserExtensionUpdate(extension.id)
  })
}

/** Settings › Review access: asks about the new warnings only, then installs exactly that package. */
export async function reviewHeldBrowserExtensionUpdate(
  extensionId: string,
  renderer: Electron.WebContents
): Promise<void> {
  const held = getHeldBrowserExtensionUpdate(extensionId)
  const extension = getBrowserExtensionInstallStore().getForWrite(extensionId)
  if (!held || extension?.source !== 'webstore') {
    forgetHeldBrowserExtensionUpdate(extensionId)
    throw new Error('No update is waiting for this extension')
  }
  const accepted = await requestBrowserExtensionInstallPrompt(renderer, {
    kind: 'permissions',
    name: extension.name,
    iconDataUrl: await readBrowserExtensionIconDataUrl(extension.path, extension.iconPath),
    permissions: held.newWarnings.permissions,
    hostPermissions: held.newWarnings.hostPermissions,
    profileLabel: null
  })
  if (!accepted) {
    return
  }
  await withBrowserExtensionLock(extensionId, async () => {
    if (!isStillInstalled(extension)) {
      throw new Error('No update is waiting for this extension')
    }
    const staged = await stageUpdate(extension, held)
    forgetHeldBrowserExtensionUpdate(extensionId)
    if (!staged) {
      return
    }
    if (!samePermissionSummary(staged.access, held.access)) {
      await discardStagedWebStoreExtension(staged)
      throw new Error('The update changed since Orca checked it; it will be offered again')
    }
    await commitStagedWebStoreExtension(staged, null)
  })
}

let checking = false

export async function checkForBrowserExtensionUpdates(): Promise<void> {
  if (!browserProfileOperationsAllowed()) {
    return
  }
  return runBrowserProfileOperation(checkUpdatesForActiveProfile)
}

async function checkUpdatesForActiveProfile(): Promise<void> {
  if (checking || !isBrowserExtensionSupportEnabled()) {
    return
  }
  checking = true
  try {
    const extensions = getBrowserExtensionInstallStore()
      .list()
      .filter((extension) => extension.source === 'webstore')
    if (extensions.length === 0) {
      return
    }
    const byId = new Map(extensions.map((extension) => [extension.id, extension]))
    const updates = await fetchAvailableUpdates(extensions)
    const offered = new Set(updates.map((update) => update.extensionId))
    for (const extension of extensions) {
      if (!offered.has(extension.id)) {
        forgetHeldBrowserExtensionUpdate(extension.id)
      }
    }
    for (const update of updates) {
      const extension = byId.get(update.extensionId)
      // Why skip a held version: it would download again only to be held again.
      if (
        !extension ||
        isBrowserExtensionBusy(extension.id) ||
        getHeldBrowserExtensionUpdate(extension.id)?.version === update.version
      ) {
        continue
      }
      try {
        await applyUpdate(extension, update)
      } catch (error) {
        console.warn(`[browser-extensions] Updating ${extension.name} failed:`, error)
      }
    }
  } catch (error) {
    console.warn('[browser-extensions] Update check failed:', error)
  } finally {
    checking = false
  }
}

let started = false

/** Checks shortly after launch and then every five hours, off the startup path. */
export function startBrowserExtensionUpdateChecks(options?: { runImmediately?: boolean }): void {
  if (started) {
    return
  }
  started = true
  if (options?.runImmediately) {
    void checkForBrowserExtensionUpdates()
  } else {
    setTimeout(() => void checkForBrowserExtensionUpdates(), FIRST_CHECK_DELAY_MS).unref()
  }
  setInterval(() => void checkForBrowserExtensionUpdates(), CHECK_INTERVAL_MS).unref()
}
