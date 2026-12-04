import { readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { readManagedEntry, writeManagedDesktopEntry } from './managed-desktop-entry'
import {
  desktopEntryOwnership,
  desktopEntryString,
  storeEntryPrefix
} from './profile-desktop-entry-format'

type ProfileLauncher = {
  path: string
  contents: string
  store: string
  profileId: string
  profileName: string
}

function decodeEntryString(value: string): string {
  return value.replace(/\\([snrt\\])/g, (_, escape: string) => {
    switch (escape) {
      case 's':
        return ' '
      case 'n':
        return '\n'
      case 'r':
        return '\r'
      case 't':
        return '\t'
      default:
        return '\\'
    }
  })
}

/** Caller holds the launcher-directory lock, including writes/pruning for the current store. */
export async function reconcileProfileLauncherNames(dir: string): Promise<void> {
  const groups = new Map<string, ProfileLauncher[]>()
  for (const fileName of await readdir(dir)) {
    if (!/^orca-profile-[0-9a-f]{8}-.+\.desktop$/.test(fileName)) {
      continue
    }
    const path = join(dir, fileName)
    const contents = await readManagedEntry(path, ['X-Orca-Managed=true'])
    if (!contents) {
      continue
    }
    const lines = contents.split('\n')
    const storeValue = lines.find((line) => line.startsWith('X-Orca-User-Data-Path='))?.slice(22)
    const profileValue = lines.find((line) => line.startsWith('X-Orca-Profile-Id='))?.slice(18)
    if (!storeValue || !profileValue) {
      continue
    }
    const store = decodeEntryString(storeValue)
    const profileId = decodeEntryString(profileValue)
    if (fileName !== `${storeEntryPrefix(store)}${encodeURIComponent(profileId)}.desktop`) {
      continue
    }
    const owned = desktopEntryOwnership(store, profileId)
    if (!owned.every((marker) => lines.includes(marker))) {
      continue
    }
    // Older Orca entries have no separate profile-name marker; their Name still contains it.
    const profileName =
      lines.find((line) => line.startsWith('X-Orca-Profile-Name='))?.slice(20) ??
      lines.find((line) => line.startsWith('Name=Orca — '))?.slice(12) ??
      lines.find((line) => line.startsWith('Name=Orca '))?.slice(10)
    if (profileName !== undefined) {
      const group = groups.get(profileName) ?? []
      group.push({ path, contents, store, profileId, profileName })
      groups.set(profileName, group)
    }
  }
  for (const launchers of groups.values()) {
    const stores = new Set(launchers.map((entry) => entry.store))
    const labelCounts = new Map<string, number>()
    for (const store of stores) {
      const label = basename(store)
      labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1)
    }
    for (const launcher of launchers) {
      let suffix = ''
      if (stores.size > 1) {
        const label = basename(launcher.store)
        const hash = storeEntryPrefix(launcher.store).slice('orca-profile-'.length, -1)
        suffix = ` (${desktopEntryString(label)}${labelCounts.get(label)! > 1 ? ` · ${hash}` : ''})`
      }
      let contents = launcher.contents.replace(
        /^Name=.*$/m,
        () => `Name=Orca ${launcher.profileName}${suffix}`
      )
      if (!contents.includes('\nX-Orca-Profile-Name=')) {
        contents += `${contents.endsWith('\n') ? '' : '\n'}X-Orca-Profile-Name=${launcher.profileName}\n`
      }
      await writeManagedDesktopEntry(
        launcher.path,
        contents,
        desktopEntryOwnership(launcher.store, launcher.profileId)
      )
    }
  }
}
