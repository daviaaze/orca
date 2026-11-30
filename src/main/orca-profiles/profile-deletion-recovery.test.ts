import fs from 'node:fs'
import * as files from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import { getOrcaProfileBrowserDefaultPartition } from '../../shared/orca-profiles/orca-profiles'
import { deriveBrowserRoutePartition } from '../browser/routing/partitions/browser-route-identity'
import { BrowserRoutePartitionBindingStore } from '../browser/routing/partitions/browser-route-partition-binding-store'
import { deleteOrcaProfile } from './profile-deletion'
import * as profiles from './profile-index-store'
import { getOrcaProfileDirectory, getOrcaProfileIndexPath } from './profile-storage-paths'
import { sweepDeletedProfileTombstones } from './storage/profile-tombstone-sweep'

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof files>()
  return { ...actual, rename: vi.fn(actual.rename), rm: vi.fn(actual.rm) }
})
const actualFiles = await vi.importActual<typeof files>('node:fs/promises')

let directory = ''
let profileId = ''
let profileDirectory = ''
let sessionDirectory = ''
let routeDirectory = ''

function pendingIntents(): string[] {
  const intents = join(directory, 'profile-deletion-intents')
  return fs.existsSync(intents)
    ? fs.readdirSync(intents).filter((name) => name.endsWith('.json'))
    : []
}

function expectClean(): void {
  expect(
    profiles.loadOrCreateProfileIndex(directory).profiles.map((profile) => profile.id)
  ).not.toContain(profileId)
  expect(fs.existsSync(profileDirectory)).toBe(false)
  expect(fs.existsSync(sessionDirectory)).toBe(false)
  expect(fs.existsSync(routeDirectory)).toBe(false)
  expect(pendingIntents()).toEqual([])
}

describe('durable profile deletion', () => {
  beforeEach(() => {
    directory = fs.mkdtempSync(join(tmpdir(), 'orca-delete-recovery-'))
    installFakeAppEnvironment({ getPath: () => directory })
    profiles.ensureActiveOrcaProfile(directory)
    profileId = profiles.createLocalOrcaProfile({ name: 'Discard' }, directory).profile.id
    profileDirectory = getOrcaProfileDirectory(profileId, directory)
    fs.writeFileSync(join(profileDirectory, 'marker'), 'profile data')
    const route = deriveBrowserRoutePartition({
      orcaProfileId: profileId,
      browserProfileId: 'default',
      authorityConnectionIdentity: 'connection',
      executionHostIdentity: 'host'
    })
    new BrowserRoutePartitionBindingStore({
      filePath: join(profileDirectory, 'browser-route-partition-bindings.json')
    }).set(route.partition, route.bindingFingerprint, 'a'.repeat(64))
    sessionDirectory = join(
      directory,
      'Partitions',
      getOrcaProfileBrowserDefaultPartition(profileId).slice(8)
    )
    routeDirectory = join(directory, 'Partitions', route.partition.slice(8))
    for (const path of [sessionDirectory, routeDirectory]) {
      fs.mkdirSync(path, { recursive: true })
      fs.writeFileSync(join(path, 'Cookies'), 'secret')
    }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'info').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.mocked(files.rename).mockImplementation(actualFiles.rename)
    vi.mocked(files.rm).mockImplementation(actualFiles.rm)
    removeTreeSync(directory)
  })

  it.each([false, true])(
    'recovers a crash before rename with corrupt primary = %s',
    async (corruptPrimary) => {
      const write = profiles.writeProfileIndex
      vi.spyOn(profiles, 'writeProfileIndex').mockImplementation((path, index) => {
        write(path, index)
        if (!index.profiles.some((profile) => profile.id === profileId)) {
          throw new Error('crash before rename')
        }
      })
      await expect(deleteOrcaProfile(profileId, { userDataPath: directory })).rejects.toThrow(
        'crash before rename'
      )
      vi.restoreAllMocks()
      expect(pendingIntents()).toHaveLength(1)
      expect(fs.readFileSync(join(sessionDirectory, 'Cookies'), 'utf8')).toBe('secret')
      if (corruptPrimary) {
        fs.writeFileSync(getOrcaProfileIndexPath(directory), '{ corrupt')
      }
      expect(
        (await profiles.readProfileIndexAsync(getOrcaProfileIndexPath(directory)))?.profiles.map(
          (profile) => profile.id
        )
      ).not.toContain(profileId)

      await sweepDeletedProfileTombstones(directory)
      await sweepDeletedProfileTombstones(directory)

      expectClean()
    }
  )

  it('retains partition ownership across a crash after rename', async () => {
    vi.mocked(files.rename).mockImplementation(async (from, to) => {
      await actualFiles.rename(from, to)
      if (from === profileDirectory) {
        throw new Error('crash after rename')
      }
    })
    await expect(deleteOrcaProfile(profileId, { userDataPath: directory })).rejects.toThrow(
      'crash after rename'
    )
    vi.restoreAllMocks()
    vi.mocked(files.rename).mockImplementation(actualFiles.rename)
    expect(fs.existsSync(profileDirectory)).toBe(false)
    expect(pendingIntents()).toHaveLength(1)

    await sweepDeletedProfileTombstones(directory)
    await sweepDeletedProfileTombstones(directory)

    expectClean()
  })

  it('reports incomplete deletion and retries partial browser cleanup after the profile directory is gone', async () => {
    vi.mocked(files.rm).mockImplementation(async (path, options) => {
      if (path === routeDirectory) {
        throw new Error('partition locked')
      }
      await actualFiles.rm(path, options)
    })
    await expect(deleteOrcaProfile(profileId, { userDataPath: directory })).rejects.toThrow(
      'partition locked'
    )
    expect(fs.existsSync(sessionDirectory)).toBe(false)
    expect(pendingIntents()).toHaveLength(1)
    vi.restoreAllMocks()
    vi.mocked(files.rm).mockImplementation(actualFiles.rm)

    await sweepDeletedProfileTombstones(directory)
    await sweepDeletedProfileTombstones(directory)

    expectClean()
  })

  it('does not erase profiles created while cleanup is pending or return a stale index', async () => {
    let createdId = ''
    vi.mocked(files.rm).mockImplementation(async (path, options) => {
      if (!createdId) {
        createdId = profiles.createLocalOrcaProfile({ name: 'Concurrent' }, directory).profile.id
      }
      await actualFiles.rm(path, options)
    })

    const result = await deleteOrcaProfile(profileId, { userDataPath: directory })

    expect(result.profiles.map((profile) => profile.id)).toContain(createdId)
    expect(
      profiles.loadOrCreateProfileIndex(directory).profiles.map((profile) => profile.id)
    ).toContain(createdId)
    expectClean()
  })

  it('does not change index ownership unless the deletion intent can be persisted', async () => {
    const before = fs.readFileSync(getOrcaProfileIndexPath(directory), 'utf8')
    fs.writeFileSync(join(directory, 'profile-deletion-intents'), 'not a directory')

    await expect(deleteOrcaProfile(profileId, { userDataPath: directory })).rejects.toThrow()

    expect(fs.readFileSync(getOrcaProfileIndexPath(directory), 'utf8')).toBe(before)
    expect(fs.readFileSync(join(profileDirectory, 'marker'), 'utf8')).toBe('profile data')
  })

  it('refuses incomplete browser ownership metadata rather than losing the cleanup manifest', async () => {
    fs.writeFileSync(join(profileDirectory, 'browser-route-partition-bindings.json'), '{ corrupt')

    await expect(deleteOrcaProfile(profileId, { userDataPath: directory })).rejects.toThrow()

    expect(
      profiles.loadOrCreateProfileIndex(directory).profiles.map((profile) => profile.id)
    ).toContain(profileId)
    expect(fs.readFileSync(join(routeDirectory, 'Cookies'), 'utf8')).toBe('secret')
  })

  it.each(['profiles', 'Partitions'])(
    'refuses symlinked %s roots without touching their targets',
    async (root) => {
      const path = join(directory, root)
      const real = join(directory, `real-${root}`)
      fs.renameSync(path, real)
      fs.symlinkSync(real, path, 'junction')
      const before = fs.readFileSync(getOrcaProfileIndexPath(directory), 'utf8')

      await expect(deleteOrcaProfile(profileId, { userDataPath: directory })).rejects.toThrow()

      expect(fs.readFileSync(getOrcaProfileIndexPath(directory), 'utf8')).toBe(before)
      expect(fs.readFileSync(join(profileDirectory, 'marker'), 'utf8')).toBe('profile data')
      expect(fs.readFileSync(join(routeDirectory, 'Cookies'), 'utf8')).toBe('secret')
    }
  )

  it('refuses an unrecognized partition in the profile namespace instead of claiming full deletion', async () => {
    const unknown = `${sessionDirectory}-unrecognized`
    fs.mkdirSync(unknown)
    fs.writeFileSync(join(unknown, 'Cookies'), 'keep unknown')

    await expect(deleteOrcaProfile(profileId, { userDataPath: directory })).rejects.toThrow(
      'orca_profile_delete_invalid_partition'
    )

    expect(fs.readFileSync(join(profileDirectory, 'marker'), 'utf8')).toBe('profile data')
    expect(fs.readFileSync(join(unknown, 'Cookies'), 'utf8')).toBe('keep unknown')
    expect(
      profiles.loadOrCreateProfileIndex(directory).profiles.map((profile) => profile.id)
    ).toContain(profileId)
  })

  it('refuses route partitions also claimed by a surviving profile', async () => {
    const other = profiles.createLocalOrcaProfile({ name: 'Keep' }, directory).profile.id
    fs.copyFileSync(
      join(profileDirectory, 'browser-route-partition-bindings.json'),
      join(getOrcaProfileDirectory(other, directory), 'browser-route-partition-bindings.json')
    )

    await expect(deleteOrcaProfile(profileId, { userDataPath: directory })).rejects.toThrow(
      'orca_profile_delete_shared_browser_partition'
    )

    expect(fs.readFileSync(join(routeDirectory, 'Cookies'), 'utf8')).toBe('secret')
    expect(fs.readFileSync(join(profileDirectory, 'marker'), 'utf8')).toBe('profile data')
    expect(
      profiles.loadOrCreateProfileIndex(directory).profiles.map((profile) => profile.id)
    ).toContain(other)
  })
})
