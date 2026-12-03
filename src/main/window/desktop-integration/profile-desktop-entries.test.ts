import {
  existsSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'
import { syncProfileDesktopEntries } from './profile-desktop-entries'
import * as entryFiles from './managed-desktop-entry'

const APP_IMAGE_PATH = '/home/user/Downloads/orca-linux.AppImage'
let USER_DATA = ''
let OTHER_USER_DATA = ''

// Per-profile entries are keyed by data dir: orca-profile-<8 hex of the data dir>-<profile id>.desktop
const PROFILE_ENTRY = /^orca-profile-[0-9a-f]{8}-(.+)\.desktop$/

const roots: string[] = []
function applicationsDir(): string {
  const dataHome = mkdtempSync(join(tmpdir(), 'orca-desktop-entries-'))
  roots.push(dataHome)
  process.env.XDG_DATA_HOME = dataHome
  USER_DATA = join(dataHome, 'orca-personal')
  OTHER_USER_DATA = join(dataHome, 'orca')
  return join(dataHome, 'applications')
}

function profile(id: string, name: string): OrcaProfileSummary {
  return {
    id,
    name,
    avatar: { kind: 'initials', initials: name.slice(0, 1).toUpperCase(), color: 'neutral' },
    kind: 'local',
    createdAt: 0,
    updatedAt: 0,
    lastOpenedAt: 0
  }
}

function writeProfiles(userDataPath: string, profiles: OrcaProfileSummary[]): void {
  mkdirSync(userDataPath, { recursive: true })
  writeFileSync(
    join(userDataPath, 'orca-profile-index.json'),
    JSON.stringify({ schemaVersion: 1, activeProfileId: profiles[0].id, profiles })
  )
}

async function sync(...profiles: OrcaProfileSummary[]): Promise<void> {
  writeProfiles(USER_DATA, profiles)
  await syncProfileDesktopEntries(USER_DATA)
}

/** File names of the per-profile entries, not counting the AppImage base entry. */
function profileEntryNames(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => PROFILE_ENTRY.test(name))
    .sort()
}

/** The one entry written for a profile id (single-store tests only). */
function readEntry(dir: string, profileId: string): string {
  const name = readdirSync(dir).find((n) => PROFILE_ENTRY.exec(n)?.[1] === profileId)
  if (name === undefined) {
    throw new Error(`no entry for profile ${profileId} in ${readdirSync(dir).join(', ')}`)
  }
  return readFileSync(join(dir, name), 'utf8')
}

beforeEach(() => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  vi.stubEnv('APPIMAGE', undefined)
  vi.stubEnv('ORCA_DESKTOP_ENTRY_EXEC', undefined)
  vi.stubEnv('XDG_DATA_HOME', undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  Reflect.deleteProperty(process, 'defaultApp')
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('syncProfileDesktopEntries', () => {
  it('uses $APPIMAGE, not the ephemeral mount execPath, for profile launchers', async () => {
    const dir = applicationsDir()
    process.env.APPIMAGE = APP_IMAGE_PATH

    await sync(profile('a', 'Work'), profile('b', 'Personal'))

    const written = readEntry(dir, 'a')
    expect(written).toContain(
      `Exec="${APP_IMAGE_PATH}" "--user-data-dir=${USER_DATA}" "--orca-profile=a"`
    )
    expect(written).not.toContain(process.execPath)
  })

  it('falls back to process.execPath outside an AppImage, and adds no base entry (deb/rpm ship one)', async () => {
    const dir = applicationsDir()

    await sync(profile('a', 'Work'), profile('b', 'Personal'))

    expect(readEntry(dir, 'a')).toContain(
      `Exec="${process.execPath}" "--user-data-dir=${USER_DATA}" "--orca-profile=a"`
    )
    expect(existsSync(join(dir, 'orca-ide.desktop'))).toBe(false)
  })

  it('opens the profile in the data dir it lives in, not the default one', async () => {
    const dir = applicationsDir()

    const userDataPath = join(USER_DATA, 'data with space', 'orca')
    writeProfiles(userDataPath, [profile('a', 'Work'), profile('b', 'Personal')])
    await syncProfileDesktopEntries(userDataPath)

    expect(readEntry(dir, 'a')).toContain(`"--user-data-dir=${userDataPath}"`)
  })

  it('lets a wrapper name the command that really starts Orca, ahead of $APPIMAGE and execPath', async () => {
    const dir = applicationsDir()
    process.env.APPIMAGE = APP_IMAGE_PATH
    process.env.ORCA_DESKTOP_ENTRY_EXEC = 'orca-personal'

    await sync(profile('a', 'Work'), profile('b', 'Personal'))

    const written = readEntry(dir, 'a')
    expect(written).toContain(
      `Exec="orca-personal" "--user-data-dir=${USER_DATA}" "--orca-profile=a"`
    )
    expect(written).not.toContain(APP_IMAGE_PATH)
  })

  it('writes nothing for an unpackaged dev launch, whose execPath is the bare electron binary', async () => {
    const dir = applicationsDir()
    Object.defineProperty(process, 'defaultApp', { value: true, configurable: true })

    await sync(profile('a', 'Work'), profile('b', 'Personal'))

    expect(existsSync(dir)).toBe(false)
  })

  it('writes nothing for a single-profile AppImage run', async () => {
    const dir = applicationsDir()
    process.env.APPIMAGE = APP_IMAGE_PATH

    await sync(profile('a', 'Default'))

    expect(existsSync(dir)).toBe(false)
  })

  it('drops only managed profile entries when the count falls back to one', async () => {
    const dir = applicationsDir()
    process.env.APPIMAGE = APP_IMAGE_PATH
    await sync(profile('a', 'Work'), profile('b', 'Personal'))

    await sync(profile('a', 'Work'))

    expect(readdirSync(dir)).toEqual([])
  })

  it('keeps two data dirs apart: same profile ids, neither store overwrites or prunes the other', async () => {
    const dir = applicationsDir()
    // Every store names its first profile `local-default`, so the ids collide across stores.
    writeProfiles(OTHER_USER_DATA, [profile('local-default', 'Work'), profile('x', 'New')])
    await syncProfileDesktopEntries(OTHER_USER_DATA)
    writeProfiles(USER_DATA, [profile('local-default', 'Personal'), profile('y', 'ntmtst')])
    await syncProfileDesktopEntries(USER_DATA)
    expect(profileEntryNames(dir)).toHaveLength(4)

    // The personal store drops back to one profile: only its own entries go.
    await sync(profile('local-default', 'Personal'))

    const remaining = profileEntryNames(dir)
    expect(remaining).toHaveLength(2)
    for (const name of remaining) {
      expect(readFileSync(join(dir, name), 'utf8')).toContain(`--user-data-dir=${OTHER_USER_DATA}`)
    }
  })

  it('preserves user-owned files, foreign store markers and symlinks during writes and prune', async () => {
    const dir = applicationsDir()
    process.env.APPIMAGE = APP_IMAGE_PATH
    await sync(profile('a', 'Work'), profile('b', 'Personal'), profile('c', 'Old'))
    const a = profileEntryNames(dir).find((name) => name.endsWith('-a.desktop'))!
    const b = profileEntryNames(dir).find((name) => name.endsWith('-b.desktop'))!
    const c = profileEntryNames(dir).find((name) => name.endsWith('-c.desktop'))!
    const target = join(process.env.XDG_DATA_HOME!, 'user-launcher.desktop')
    const userEntry = '[Desktop Entry]\nName=User customized\nExec=/user/command\n'
    writeFileSync(target, userEntry)
    rmSync(join(dir, a))
    symlinkSync(target, join(dir, a))
    writeFileSync(join(dir, b), userEntry)
    const foreign = readFileSync(join(dir, c), 'utf8').replace(
      `X-Orca-User-Data-Path=${USER_DATA}`,
      `X-Orca-User-Data-Path=${OTHER_USER_DATA}`
    )
    writeFileSync(join(dir, c), foreign)
    writeFileSync(join(dir, 'orca-ide.desktop'), userEntry)

    await sync(profile('a', 'Renamed'), profile('b', 'Renamed'), profile('d', 'New'))

    expect(lstatSync(join(dir, a)).isSymbolicLink()).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe(userEntry)
    expect(readFileSync(join(dir, b), 'utf8')).toBe(userEntry)
    expect(readFileSync(join(dir, c), 'utf8')).toBe(foreign)
    expect(readFileSync(join(dir, 'orca-ide.desktop'), 'utf8')).toBe(userEntry)
    expect(readEntry(dir, 'd')).toContain('Name=Orca — New')

    await sync(profile('d', 'New'))

    expect(lstatSync(join(dir, a)).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(dir, b), 'utf8')).toBe(userEntry)
    expect(readFileSync(join(dir, c), 'utf8')).toBe(foreign)
    expect(profileEntryNames(dir)).toEqual([a, b, c].sort())
  })

  it('replaces a managed entry atomically without changing a hard-linked old copy', async () => {
    const dir = applicationsDir()
    await sync(profile('a', 'Work'), profile('b', 'Personal'))
    const a = profileEntryNames(dir).find((name) => name.endsWith('-a.desktop'))!
    const old = join(process.env.XDG_DATA_HOME!, 'old-entry.desktop')
    const contents = readFileSync(join(dir, a), 'utf8')
    linkSync(join(dir, a), old)

    await sync(profile('a', 'Renamed'), profile('b', 'Personal'))

    expect(readFileSync(old, 'utf8')).toBe(contents)
    expect(readEntry(dir, 'a')).toContain('Name=Orca — Renamed')
    expect(readdirSync(dir).sort()).toEqual(profileEntryNames(dir))
  })

  it('writes a newline in a profile name as an escape, never as a key of its own', async () => {
    const dir = applicationsDir()
    await sync(profile('a', 'Evil\nHidden=true\nExec=/bin/evil'), profile('b', 'Personal'))

    const lines = readEntry(dir, 'a').split('\n')
    expect(lines.map((line) => line.split('=')[0])).toEqual([
      '[Desktop Entry]',
      'Type',
      'Name',
      'GenericName',
      'Exec',
      'Icon',
      'Terminal',
      'StartupWMClass',
      'Categories',
      'X-Orca-Managed',
      'X-Orca-User-Data-Path',
      'X-Orca-Profile-Id',
      ''
    ])
    expect(lines).toContain('Name=Orca — Evil\\nHidden=true\\nExec=/bin/evil')
  })
  it('does not rewrite an unchanged managed entry', async () => {
    const dir = applicationsDir()
    await sync(profile('a', 'Work'), profile('b', 'Personal'))
    const a = profileEntryNames(dir).find((name) => name.endsWith('-a.desktop'))!
    const before = statSync(join(dir, a))

    await sync(profile('a', 'Work'), profile('b', 'Personal'))

    const after = statSync(join(dir, a))
    expect(after.ino).toBe(before.ino)
    expect(after.mtimeMs).toBe(before.mtimeMs)
  })

  it('coalesces an in-flight stale pass and rereads current names and deletions before settling', async () => {
    const dir = applicationsDir()
    writeProfiles(USER_DATA, [
      profile('a', 'Old name'),
      profile('b', 'Deleted'),
      profile('c', 'Keep')
    ])
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const write = entryFiles.writeManagedDesktopEntry
    let paused = false
    vi.spyOn(entryFiles, 'writeManagedDesktopEntry').mockImplementation(async (...args) => {
      if (!paused) {
        paused = true
        entered.resolve()
        await release.promise
      }
      await write(...args)
    })
    const first = syncProfileDesktopEntries(USER_DATA)
    await entered.promise
    writeProfiles(USER_DATA, [profile('a', 'Current name'), profile('c', 'Keep')])
    const latest = syncProfileDesktopEntries(USER_DATA)
    release.resolve()
    await Promise.all([first, latest])

    expect(readEntry(dir, 'a')).toContain('Name=Orca — Current name')
    expect(profileEntryNames(dir).some((name) => name.endsWith('-b.desktop'))).toBe(false)
    expect(readEntry(dir, 'c')).toContain('Name=Orca — Keep')
  })

  it('escapes the Exec characters a reader would expand, so launcher and data dir come back verbatim', async () => {
    const dir = applicationsDir()
    process.env.ORCA_DESKTOP_ENTRY_EXEC = '/opt/my "orca"/$x `y`/bin'

    const userDataPath = join(USER_DATA, 'data/100%/a "b" $c `d` \\e')
    writeProfiles(userDataPath, [profile('a', 'Work'), profile('b', 'Personal')])
    await syncProfileDesktopEntries(userDataPath)

    expect(readEntry(dir, 'a')).toContain(
      'Exec="/opt/my \\\\"orca\\\\"/\\\\$x \\\\`y\\\\`/bin" "--user-data-dir=/data/100%%/a \\\\"b\\\\" \\\\$c \\\\`d\\\\` \\\\\\\\e" "--orca-profile=a"'.replace(
        '/data/100%%/',
        `${USER_DATA}/data/100%%/`
      )
    )
  })
})
