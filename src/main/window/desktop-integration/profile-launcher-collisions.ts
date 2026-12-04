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
  displayName: string
  hasStoreLabel: boolean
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
  const launchers: ProfileLauncher[] = []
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
      const launcher = {
        path,
        contents,
        store,
        profileId,
        profileName,
        displayName: `Orca ${profileName}`,
        hasStoreLabel: false
      }
      group.push(launcher)
      groups.set(profileName, group)
      launchers.push(launcher)
    }
  }
  for (const group of groups.values()) {
    const stores = new Set(group.map((entry) => entry.store))
    const hasStoreLabel = stores.size > 1
    const labelCounts = new Map<string, number>()
    for (const store of stores) {
      const label = basename(store)
      labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1)
    }
    for (const launcher of group) {
      launcher.hasStoreLabel = hasStoreLabel
      if (hasStoreLabel) {
        const label = basename(launcher.store)
        const hash = storeEntryPrefix(launcher.store).slice('orca-profile-'.length, -1)
        launcher.displayName += ` (${desktopEntryString(label)}${labelCounts.get(label)! > 1 ? ` · ${hash}` : ''})`
      }
    }
  }

  // Literal names win; generated suffixes must not consume another launcher's proposed name.
  const reserved = new Set<string>()
  for (const launcher of launchers) {
    reserved.add(launcher.displayName)
  }
  launchers.sort((a, b) => {
    if (a.hasStoreLabel !== b.hasStoreLabel) {
      return a.hasStoreLabel ? 1 : -1
    }
    if (a.path === b.path) {
      return 0
    }
    return a.path < b.path ? -1 : 1
  })
  const assigned = new Set<string>()
  for (const launcher of launchers) {
    const proposed = launcher.displayName
    let ordinal = 2
    while (
      assigned.has(launcher.displayName) ||
      (launcher.displayName !== proposed && reserved.has(launcher.displayName))
    ) {
      launcher.displayName = `${proposed} (${ordinal++})`
    }
    assigned.add(launcher.displayName)
  }

  for (const launcher of launchers) {
    let contents = launcher.contents.replace(/^Name=.*$/m, () => `Name=${launcher.displayName}`)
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
