import { createHash } from 'node:crypto'
import {
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { syncProfileDesktopEntries } from './profile-desktop-entries'

let root = ''
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

it('disambiguates both stores, restores names after removal and never renames user-owned entries', async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-launcher-collisions-'))
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  vi.stubEnv('XDG_DATA_HOME', root)
  const personal = join(root, 'personal')
  const work = join(root, 'work')
  const dir = join(root, 'applications')
  const profiles = [
    { id: 'local-default', name: 'Work' },
    { id: 'second', name: 'Other' }
  ].map((profile) => ({
    ...profile,
    kind: 'local',
    avatar: { kind: 'initials', initials: 'W', color: 'neutral' },
    createdAt: 0,
    updatedAt: 0,
    lastOpenedAt: 0
  }))
  for (const store of [personal, work]) {
    mkdirSync(store)
    writeFileSync(
      join(store, 'orca-profile-index.json'),
      JSON.stringify({
        schemaVersion: 1,
        activeProfileId: 'local-default',
        profiles
      })
    )
  }
  await syncProfileDesktopEntries(personal)
  const first = readdirSync(dir).find((name) => name.endsWith('-local-default.desktop'))!
  expect(readFileSync(join(dir, first), 'utf8')).toContain('Name=Orca Work\n')
  // A second store must migrate existing Orca launchers without needing the older store to run.
  writeFileSync(
    join(dir, first),
    readFileSync(join(dir, first), 'utf8')
      .replace(/^X-Orca-Profile-Name=.*\n/m, '')
      .replace('Name=Orca Work', 'Name=Orca — Work')
  )
  const hash = createHash('sha1').update(work).digest('hex').slice(0, 8)
  const userPath = join(dir, `orca-profile-${hash}-second.desktop`)
  const userEntry = '[Desktop Entry]\nName=Orca Work\nExec=/user/orca\n'
  writeFileSync(userPath, userEntry)

  await syncProfileDesktopEntries(work)

  const contents = readdirSync(dir)
    .filter((name) => name.endsWith('-local-default.desktop'))
    .map((name) => readFileSync(join(dir, name), 'utf8'))
  expect(contents.some((entry) => entry.includes('Name=Orca Work (personal)\n'))).toBe(true)
  expect(contents.some((entry) => entry.includes('Name=Orca Work (work)\n'))).toBe(true)
  expect(readFileSync(userPath, 'utf8')).toBe(userEntry)

  writeFileSync(
    join(work, 'orca-profile-index.json'),
    JSON.stringify({
      schemaVersion: 1,
      activeProfileId: 'local-default',
      profiles: [profiles[0]]
    })
  )
  await syncProfileDesktopEntries(work)
  expect(readFileSync(join(dir, first), 'utf8')).toContain('Name=Orca Work\n')
  expect(readFileSync(userPath, 'utf8')).toBe(userEntry)
})

it.each(['different', 'same'])(
  'reserves literal names before qualified names and ordinal fallbacks with %s store labels',
  async (labels) => {
    root = mkdtempSync(join(tmpdir(), 'orca-launcher-global-names-'))
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    vi.stubEnv('XDG_DATA_HOME', root)
    const personal = join(root, 'personal')
    const work = labels === 'same' ? join(root, 'another', 'personal') : join(root, 'work')
    const hash = createHash('sha1').update(personal).digest('hex').slice(0, 8)
    const label = labels === 'same' ? `personal · ${hash}` : 'personal'
    const literalName = `Work (${label})`
    const fallbackLiteralName = `${literalName} (2)`
    const dir = join(root, 'applications')
    for (const entry of [
      {
        store: personal,
        profiles: [
          { id: 'local-default', name: 'Work' },
          { id: 'literal-qualified', name: literalName },
          { id: 'literal-fallback', name: fallbackLiteralName },
          { id: 'ordinary', name: 'Focus' }
        ]
      },
      {
        store: work,
        profiles: [
          { id: 'local-default', name: 'Work' },
          { id: 'other', name: 'Other' }
        ]
      }
    ]) {
      mkdirSync(entry.store, { recursive: true })
      writeFileSync(
        join(entry.store, 'orca-profile-index.json'),
        JSON.stringify({
          schemaVersion: 1,
          activeProfileId: 'local-default',
          profiles: entry.profiles.map((profile) => ({
            ...profile,
            kind: 'local',
            avatar: { kind: 'initials', initials: 'W', color: 'neutral' },
            createdAt: 0,
            updatedAt: 0,
            lastOpenedAt: 0
          }))
        })
      )
    }
    const snapshot = () =>
      Object.fromEntries(
        readdirSync(dir)
          .filter((name) => name.endsWith('.desktop'))
          .sort()
          .map((name) => [name, readFileSync(join(dir, name), 'utf8')])
      )
    await syncProfileDesktopEntries(personal)
    const before = snapshot()
    const userContents = `[Desktop Entry]\nName=Orca ${literalName}\nExec=/custom/orca\n`
    const userFile = join(dir, 'user-owned.desktop')
    const target = join(root, 'user-target.desktop')
    const symlink = join(dir, `orca-profile-${hash}-ignored.desktop`)
    writeFileSync(userFile, userContents)
    writeFileSync(target, userContents)
    symlinkSync(target, symlink)

    await syncProfileDesktopEntries(work)

    const after = snapshot()
    const names = Object.values(after)
      .filter((contents) => contents.includes('\nX-Orca-Managed=true\n'))
      .map((contents) => contents.split('\n').find((line) => line.startsWith('Name=')))
    expect(names).toHaveLength(6)
    expect(new Set(names).size).toBe(names.length)
    expect(names).toContain(`Name=Orca ${literalName}`)
    expect(names).toContain(`Name=Orca ${fallbackLiteralName}`)
    expect(names).toContain('Name=Orca Focus')
    expect(names).toContain('Name=Orca Other')
    for (const [file, contents] of Object.entries(before)) {
      expect(after[file].replace(/^Name=.*$/m, '')).toBe(contents.replace(/^Name=.*$/m, ''))
    }
    expect(readFileSync(userFile, 'utf8')).toBe(userContents)
    expect(readFileSync(target, 'utf8')).toBe(userContents)
    expect(lstatSync(symlink).isSymbolicLink()).toBe(true)

    await syncProfileDesktopEntries(personal)
    await syncProfileDesktopEntries(work)
    expect(snapshot()).toEqual(after)
    expect(lstatSync(symlink).isSymbolicLink()).toBe(true)
  }
)
