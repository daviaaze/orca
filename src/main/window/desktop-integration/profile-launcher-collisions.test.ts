import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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
