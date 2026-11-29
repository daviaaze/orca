import { createHash } from 'node:crypto'
import { mkdir, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'
import { removeManagedDesktopEntry, writeManagedDesktopEntry } from './managed-desktop-entry'
import { readProfileIndexAsync } from '../../orca-profiles/profile-index-store'
import { getOrcaProfileIndexPath } from '../../orca-profiles/profile-storage-paths'

type DesktopEntrySync = { dirty: boolean; promise: Promise<void> }
const pendingSyncs = new Map<string, DesktopEntrySync>()

/**
 * Several data dirs can share one launcher directory (a work store and a personal store, a dev profile),
 * and every store names its first profile `local-default`. Entries are therefore keyed by the data dir
 * they belong to, so two stores neither overwrite each other's files nor prune them.
 */
function storeEntryPrefix(userDataPath: string): string {
  return `orca-profile-${createHash('sha1').update(userDataPath).digest('hex').slice(0, 8)}-`
}

/**
 * A Desktop Entry string value (the spec's string/localestring type). A reader splits a file on newlines,
 * so an unescaped newline in a profile name would write new keys (`Hidden=true` hides the launcher).
 * Backslash, newline, CR and tab are escaped; leading and trailing spaces, which a reader strips, become `\s`.
 */
function desktopEntryString(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/^ +/, (spaces) => '\\s'.repeat(spaces.length))
    .replace(/ +$/, (spaces) => '\\s'.repeat(spaces.length))
}

/**
 * The Exec= value for an argv. Each argument is double-quoted, since it may hold spaces; inside double quotes
 * a reader still expands `"`, `` ` ``, `$` and `\`, so those are backslash-escaped, and `%` starts a field
 * code, so it is doubled. The whole value is then escaped as a Desktop Entry string, which doubles those
 * backslashes again.
 */
function execValue(args: readonly string[]): string {
  const quoted = args.map((arg) => `"${arg.replace(/["`$\\]/g, '\\$&').replace(/%/g, '%%')}"`)
  return desktopEntryString(quoted.join(' '))
}

function desktopEntryOwnership(userDataPath: string, profileId: string): string[] {
  return [
    'X-Orca-Managed=true',
    `X-Orca-User-Data-Path=${desktopEntryString(userDataPath)}`,
    `X-Orca-Profile-Id=${desktopEntryString(profileId)}`
  ]
}

function desktopEntryContents(
  profile: OrcaProfileSummary,
  launcher: string,
  userDataPath: string
): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${desktopEntryString(`Orca — ${profile.name}`)}`,
    'GenericName=IDE',
    // The data dir is spelled out so the launcher opens the store this profile lives in, not whichever
    // one the bare command defaults to (a wrapper may have pointed this run elsewhere).
    `Exec=${execValue([launcher, `--user-data-dir=${userDataPath}`, `--orca-profile=${profile.id}`])}`,
    // Matches electron-builder's Linux executableName so the installed icon resolves by name.
    'Icon=orca-ide',
    'Terminal=false',
    // Matches the main app's window class so docks group these launches with it, not as a stray window.
    'StartupWMClass=orca',
    'Categories=Development;IDE;',
    ...desktopEntryOwnership(userDataPath, profile.id),
    ''
  ].join('\n')
}

/**
 * Every launcher this run wants on disk, by file name.
 *
 * Exec= must name something that still starts Orca on the next boot, and `process.execPath` often does
 * not:
 * - Inside a running AppImage it is the ephemeral FUSE mount (`/tmp/.mount_orcaXXXXXX/orca-ide`), unique
 *   per launch and gone once the process exits. The AppImage runtime sets $APPIMAGE to the stable file
 *   the user actually launched, so prefer that.
 * - Behind a wrapper (a Nix FHS environment, a Flatpak, a personal script that fixes the data dir) it is
 *   the bare binary, which cannot start Orca without the wrapper. Such a package sets
 *   $ORCA_DESKTOP_ENTRY_EXEC to the command that does, and that wins over everything else.
 *
 * Per-profile entries exist only with more than one profile (nothing to pick between otherwise).
 */
function plannedDesktopEntries(
  profiles: readonly OrcaProfileSummary[],
  userDataPath: string,
  entryPrefix: string
): Map<string, string> {
  const appImagePath = process.env.APPIMAGE?.trim()
  const launcher = process.env.ORCA_DESKTOP_ENTRY_EXEC?.trim() || appImagePath || process.execPath
  const planned = new Map<string, string>()
  if (profiles.length > 1) {
    for (const profile of profiles) {
      planned.set(
        `${entryPrefix}${encodeURIComponent(profile.id)}.desktop`,
        desktopEntryContents(profile, launcher, userDataPath)
      )
    }
  }
  return planned
}

/**
 * Call after a committed profile edit; completion includes any coalesced requests for this store.
 * Every pass reads the current index, and errors stay internal so callers can fire-and-forget.
 */
export function syncProfileDesktopEntries(userDataPath: string): Promise<void> {
  if (process.platform !== 'linux' || process.defaultApp) {
    return Promise.resolve()
  }
  const pending = pendingSyncs.get(userDataPath)
  if (pending) {
    pending.dirty = true
    return pending.promise
  }
  const job: DesktopEntrySync = {
    dirty: true,
    promise: Promise.resolve().then(async () => {
      try {
        while (job.dirty) {
          job.dirty = false
          try {
            await reconcileDesktopEntries(userDataPath)
          } catch (error) {
            console.warn('[profile-desktop-entries] failed to sync desktop entries:', error)
          }
        }
      } finally {
        pendingSyncs.delete(userDataPath)
      }
    })
  }
  pendingSyncs.set(userDataPath, job)
  return job.promise
}

async function reconcileDesktopEntries(userDataPath: string): Promise<void> {
  const index = await readProfileIndexAsync(getOrcaProfileIndexPath(userDataPath))
  if (!index) {
    throw new Error('Could not read the current profile index for desktop entries')
  }
  const dir = join(
    process.env.XDG_DATA_HOME?.trim() || join(homedir(), '.local', 'share'),
    'applications'
  )
  const entryPrefix = storeEntryPrefix(userDataPath)
  const planned = plannedDesktopEntries(index.profiles, userDataPath, entryPrefix)
  if (planned.size > 0) {
    await mkdir(dir, { recursive: true })
    for (const [fileName, contents] of planned) {
      try {
        const profileId = fileName.slice(entryPrefix.length, -'.desktop'.length)
        await writeManagedDesktopEntry(
          join(dir, fileName),
          contents,
          desktopEntryOwnership(userDataPath, profileId)
        )
      } catch (error) {
        console.warn(`[profile-desktop-entries] failed to write ${fileName}:`, error)
      }
    }
  }
  await pruneStaleDesktopEntries(dir, entryPrefix, new Set(planned.keys()), userDataPath)
}

/** Drops this store's entries that this run no longer wants: a profile deleted, or the count back at one. */
async function pruneStaleDesktopEntries(
  dir: string,
  entryPrefix: string,
  keepFileNames: ReadonlySet<string>,
  userDataPath: string
): Promise<void> {
  let existing: string[]
  try {
    existing = await readdir(dir)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return
    }
    throw error
  }
  for (const fileName of existing) {
    if (
      fileName.startsWith(entryPrefix) &&
      fileName.endsWith('.desktop') &&
      !keepFileNames.has(fileName)
    ) {
      try {
        const profileId = fileName.slice(entryPrefix.length, -'.desktop'.length)
        await removeManagedDesktopEntry(
          join(dir, fileName),
          desktopEntryOwnership(userDataPath, profileId)
        )
      } catch (error) {
        console.warn(
          `[profile-desktop-entries] failed to remove stale entry ${fileName}:`,
          error instanceof Error ? error.message : String(error)
        )
      }
    }
  }
}
