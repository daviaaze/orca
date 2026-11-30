import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { readProfileIndexAsync } from '../profile-index-store'
import { getOrcaProfileIndexPath, getOrcaProfilesDirectory } from '../profile-storage-paths'
import { recoverPendingProfileDeletions } from './profile-deletion-recovery'
import {
  profileDeletionDirectoryIdentityAsync,
  assertProfileDeletionIndexPathsAsync
} from './profile-deletion-paths'
import {
  cachedProfileDeletionIntents,
  initializeProfileDeletionIndexState
} from './profile-deletion-index-state'

// Legacy deletes predate the journal and used only a timestamp suffix.
const TOMBSTONE_PATTERN = /^([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.deleted-\d+$/

/** Replay durable deletion intents, then reclaim unindexed legacy tombstones; failures remain pending. */
export async function sweepDeletedProfileTombstones(userDataPath: string): Promise<string[]> {
  const swept: string[] = []
  try {
    await initializeProfileDeletionIndexState(userDataPath)
    if (cachedProfileDeletionIntents(userDataPath)?.length) {
      swept.push(...(await recoverPendingProfileDeletions(userDataPath)))
    }
    await assertProfileDeletionIndexPathsAsync(userDataPath, getOrcaProfileIndexPath(userDataPath))
    // Without a readable index there is no way to tell a dead profile from a live one.
    const index = await readProfileIndexAsync(getOrcaProfileIndexPath(userDataPath), {
      includePendingDeletions: true
    })
    if (!index) {
      return swept
    }
    const liveProfileIds = new Set(index.profiles.map((profile) => profile.id))
    const profilesDirectory = getOrcaProfilesDirectory(userDataPath)
    await profileDeletionDirectoryIdentityAsync(userDataPath, profilesDirectory)
    const entries = await readdir(profilesDirectory, { withFileTypes: true })
    for (const entry of entries) {
      const profileId = TOMBSTONE_PATTERN.exec(entry.name)?.[1]
      if (!profileId || !entry.isDirectory() || liveProfileIds.has(profileId)) {
        continue
      }
      try {
        const latest = await readProfileIndexAsync(getOrcaProfileIndexPath(userDataPath), {
          includePendingDeletions: true
        })
        if (!latest || latest.profiles.some((profile) => profile.id === profileId)) {
          continue
        }
        await profileDeletionDirectoryIdentityAsync(
          userDataPath,
          join(profilesDirectory, entry.name)
        )
        await rm(join(profilesDirectory, entry.name), { recursive: true, force: true })
        swept.push(entry.name)
        console.info(`[orca-profiles] Finished removing deleted profile data ${entry.name}`)
      } catch (error) {
        console.warn(
          `[orca-profiles] Could not finish removing ${entry.name}:`,
          error instanceof Error ? error.message : String(error)
        )
      }
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      console.warn(
        '[orca-profiles] Could not sweep deleted profile data:',
        error instanceof Error ? error.message : String(error)
      )
    }
  }
  return swept
}
