import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import type {
  OrcaProfileIndex,
  OrcaProfileSummary
} from '../../../shared/orca-profiles/orca-profiles'
import * as backups from '../../filesystem/rolling-file-backup'
import { deleteOrcaProfile } from '../profile-deletion'
import * as profiles from '../profile-index-store'
import { getOrcaProfileDirectory, getOrcaProfileIndexPath } from '../profile-storage-paths'
import { markOrcaProfileOpenedThisRun } from '../profiles-opened-this-run'
import * as moves from '../project-transfer/profile-project-move-intent'
import { readProfileDeletionIntents } from './profile-deletion-intent'
import { sweepDeletedProfileTombstones } from './profile-tombstone-sweep'
import * as browserStorage from './profile-browser-storage-directories'

let directory = ''
let profileId = ''
let profileDirectory = ''
let indexPath = ''
let initial: OrcaProfileIndex

async function preparePendingDeletion(): Promise<void> {
  const write = vi.spyOn(profiles, 'writeProfileIndex').mockImplementation(() => {
    throw new Error('crash after intent')
  })
  await expect(deleteOrcaProfile(profileId, { userDataPath: directory })).rejects.toThrow(
    'crash after intent'
  )
  write.mockRestore()
  expect(readProfileDeletionIntents(directory)).toHaveLength(1)
}

function expectProfileData(): void {
  expect(fs.readFileSync(join(profileDirectory, 'marker'), 'utf8')).toBe('keep')
}

describe('profile deletion intent safety', () => {
  beforeEach(() => {
    directory = fs.mkdtempSync(join(tmpdir(), 'orca-delete-intent-'))
    installFakeAppEnvironment({ getPath: () => directory })
    profiles.ensureActiveOrcaProfile(directory)
    profileId = profiles.createLocalOrcaProfile({ name: 'Discard' }, directory).profile.id
    profileDirectory = getOrcaProfileDirectory(profileId, directory)
    indexPath = getOrcaProfileIndexPath(directory)
    fs.writeFileSync(join(profileDirectory, 'marker'), 'keep')
    initial = profiles.loadOrCreateProfileIndex(directory)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    syncBuiltinESMExports()
    removeTreeSync(directory)
  })

  it('quarantines an intent before either index copy changes and completes it idempotently', async () => {
    const before = fs.readFileSync(indexPath, 'utf8')
    await preparePendingDeletion()
    expect(fs.readFileSync(indexPath, 'utf8')).toBe(before)
    expect(
      profiles.loadOrCreateProfileIndex(directory).profiles.map((profile) => profile.id)
    ).not.toContain(profileId)

    await sweepDeletedProfileTombstones(directory)
    expect(await sweepDeletedProfileTombstones(directory)).toEqual([])

    expect(fs.existsSync(profileDirectory)).toBe(false)
    expect(readProfileDeletionIntents(directory)).toEqual([])
    expect(fs.readFileSync(`${indexPath}.bak`, 'utf8')).not.toContain(profileId)
  })

  it.each(['active', 'signed-in', 'opened', 'replaced', 'renamed'])(
    'preserves a profile that becomes %s after the intent',
    async (change) => {
      await preparePendingDeletion()
      const changed: OrcaProfileIndex = {
        ...initial,
        activeProfileId: change === 'active' ? profileId : initial.activeProfileId,
        profiles: initial.profiles.map<OrcaProfileSummary>((profile) => {
          if (profile.id !== profileId) {
            return profile
          }
          if (change === 'signed-in') {
            return { ...profile, kind: 'cloud-linked' }
          }
          if (change === 'replaced') {
            return { ...profile, createdAt: profile.createdAt + 1 }
          }
          if (change === 'renamed') {
            return { ...profile, name: 'Keep renamed', updatedAt: profile.updatedAt + 1 }
          }
          return profile
        })
      }
      profiles.writeProfileIndex(indexPath, changed)
      if (change === 'opened') {
        markOrcaProfileOpenedThisRun(profileId)
      }
      const before = fs.readFileSync(indexPath, 'utf8')

      expect(await sweepDeletedProfileTombstones(directory)).toEqual([])

      expect(fs.readFileSync(indexPath, 'utf8')).toBe(before)
      expectProfileData()
      expect(readProfileDeletionIntents(directory)).toHaveLength(1)
    }
  )

  it('refuses move recovery before creating an intent or changing the profile index', async () => {
    vi.spyOn(moves, 'recoverPendingProfileProjectMoves').mockImplementation(() => {
      throw new Error('live source move')
    })
    const before = fs.readFileSync(indexPath, 'utf8')

    await expect(deleteOrcaProfile(profileId, { userDataPath: directory })).rejects.toThrow(
      'live source move'
    )

    expect(fs.readFileSync(indexPath, 'utf8')).toBe(before)
    expect(readProfileDeletionIntents(directory)).toEqual([])
    expectProfileData()
  })

  it.each(['../precious', '/precious', 'other-profile-browser-default'])(
    'rejects a journal partition path %s',
    async (name) => {
      await preparePendingDeletion()
      const intent = readProfileDeletionIntents(directory)[0]
      const path = join(directory, 'profile-deletion-intents', `${profileId}.json`)
      fs.writeFileSync(path, JSON.stringify({ ...intent, partitions: [{ name, identity: null }] }))
      const before = fs.readFileSync(indexPath, 'utf8')

      expect(await sweepDeletedProfileTombstones(directory)).toEqual([])

      expect(fs.readFileSync(indexPath, 'utf8')).toBe(before)
      expectProfileData()
      expect(fs.existsSync(path)).toBe(true)
    }
  )

  it('does not remove a replacement directory with the same profile id', async () => {
    await preparePendingDeletion()
    fs.renameSync(profileDirectory, `${profileDirectory}-original`)
    fs.mkdirSync(profileDirectory)
    fs.writeFileSync(join(profileDirectory, 'marker'), 'replacement')
    const before = fs.readFileSync(indexPath, 'utf8')

    expect(await sweepDeletedProfileTombstones(directory)).toEqual([])

    expect(fs.readFileSync(indexPath, 'utf8')).toBe(before)
    expect(fs.readFileSync(join(profileDirectory, 'marker'), 'utf8')).toBe('replacement')
    expect(fs.readFileSync(join(`${profileDirectory}-original`, 'marker'), 'utf8')).toBe('keep')
    expect(readProfileDeletionIntents(directory)).toHaveLength(1)
  })

  it('retains the intent and reports failure if refreshing the backup fails', async () => {
    vi.spyOn(backups, 'writeRollingFileBackup').mockImplementation(() => {
      throw new Error('backup locked')
    })

    await expect(deleteOrcaProfile(profileId, { userDataPath: directory })).rejects.toThrow(
      'backup locked'
    )

    expectProfileData()
    expect(readProfileDeletionIntents(directory)).toHaveLength(1)
    vi.restoreAllMocks()
    await sweepDeletedProfileTombstones(directory)
    expect(fs.existsSync(profileDirectory)).toBe(false)
    expect(readProfileDeletionIntents(directory)).toEqual([])
  })

  it('does not report full deletion when clearing the journal fails', async () => {
    const remove = fs.rmSync
    vi.spyOn(fs, 'rmSync').mockImplementation((path, options) => {
      if (path === join(directory, 'profile-deletion-intents', `${profileId}.json`)) {
        throw new Error('intent locked')
      }
      remove(path, options)
    })
    syncBuiltinESMExports()

    await expect(deleteOrcaProfile(profileId, { userDataPath: directory })).rejects.toThrow(
      'intent locked'
    )

    expect(fs.existsSync(profileDirectory)).toBe(false)
    expect(readProfileDeletionIntents(directory)).toHaveLength(1)
    vi.restoreAllMocks()
    syncBuiltinESMExports()
    await sweepDeletedProfileTombstones(directory)
    expect(readProfileDeletionIntents(directory)).toEqual([])
  })

  it.each(['active', 'renamed'])(
    'rechecks a profile made %s while discovering browser storage',
    async (change) => {
      const discover = browserStorage.listOrcaProfileBrowserStorageDirectories
      vi.spyOn(browserStorage, 'listOrcaProfileBrowserStorageDirectories').mockImplementation(
        async (...args) => {
          const directories = await discover(...args)
          profiles.writeProfileIndex(indexPath, {
            ...initial,
            activeProfileId: change === 'active' ? profileId : initial.activeProfileId,
            profiles: initial.profiles.map((profile) =>
              profile.id === profileId && change === 'renamed'
                ? { ...profile, name: 'Keep' }
                : profile
            )
          })
          return directories
        }
      )

      await expect(deleteOrcaProfile(profileId, { userDataPath: directory })).rejects.toThrow()

      expect(
        profiles.loadOrCreateProfileIndex(directory).profiles.map((profile) => profile.id)
      ).toContain(profileId)
      expect(readProfileDeletionIntents(directory)).toEqual([])
      expectProfileData()
    }
  )

  it.each(['index', 'backup', 'intent', 'intent-directory', 'profile'])(
    'refuses symlinked %s recovery entries',
    async (entry) => {
      await preparePendingDeletion()
      const intentDirectory = join(directory, 'profile-deletion-intents')
      const path =
        entry === 'index'
          ? indexPath
          : entry === 'backup'
            ? `${indexPath}.bak`
            : entry === 'intent'
              ? join(intentDirectory, `${profileId}.json`)
              : entry === 'intent-directory'
                ? intentDirectory
                : profileDirectory
      const isDirectory = fs.lstatSync(path).isDirectory()
      fs.renameSync(path, `${path}.saved`)
      fs.symlinkSync(`${path}.saved`, path, isDirectory ? 'junction' : 'file')
      const before = fs.readFileSync(indexPath, 'utf8')

      expect(await sweepDeletedProfileTombstones(directory)).toEqual([])

      expect(fs.readFileSync(indexPath, 'utf8')).toBe(before)
      expectProfileData()
    }
  )

  it('never follows a symlink at the index writer temporary path', async () => {
    await preparePendingDeletion()
    const unrelated = join(directory, 'precious.txt')
    fs.writeFileSync(unrelated, 'keep unrelated')
    fs.symlinkSync(unrelated, `${indexPath}.tmp`, 'file')
    const before = fs.readFileSync(indexPath, 'utf8')

    expect(await sweepDeletedProfileTombstones(directory)).toEqual([])

    expect(fs.readFileSync(unrelated, 'utf8')).toBe('keep unrelated')
    expect(fs.readFileSync(indexPath, 'utf8')).toBe(before)
    expectProfileData()
    expect(readProfileDeletionIntents(directory)).toHaveLength(1)
  })
})
