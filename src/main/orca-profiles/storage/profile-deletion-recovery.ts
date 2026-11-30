import { rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { OrcaProfileIndex } from '../../../shared/orca-profiles/orca-profiles'
import { orcaProfileDeleteBlockedReason } from '../../../shared/orca-profiles/orca-profile-edits'
import {
  bestEffortFsyncDirectorySync,
  fsyncFileSync
} from '../../../shared/secure-storage/secure-file'
import { writeRollingFileBackup } from '../../filesystem/rolling-file-backup'
import { readProfileIndex, writeProfileIndex } from '../profile-index-store'
import {
  getOrcaProfileDirectory,
  getOrcaProfileIndexPath,
  getOrcaProfilesDirectory
} from '../profile-storage-paths'
import { orcaProfilesOpenedThisRun } from '../profiles-opened-this-run'
import { runExclusiveProfileStoreOperation } from '../../startup/profile-startup/profile-store-exclusion'
import { assertProfileBrowserPartitionsUnclaimed } from './profile-browser-storage-directories'
import {
  profileDeletionMatches,
  profileDeletionTombstoneName,
  readProfileDeletionIntents,
  removeProfileDeletionIntent,
  type ProfileDeletionIntent
} from './profile-deletion-intent'
import {
  assertProfileDeletionDirectoryIdentity,
  assertProfileDeletionIndexPaths
} from './profile-deletion-paths'

export function assertPendingProfileDeletionAllowed(
  userDataPath: string,
  intent: ProfileDeletionIntent,
  openedProfileIds: readonly string[] = []
): OrcaProfileIndex {
  const path = getOrcaProfileIndexPath(userDataPath)
  assertProfileDeletionIndexPaths(userDataPath, path)
  const index = readProfileIndex(path, { includePendingDeletions: true })
  if (!index) {
    throw new Error('orca_profile_delete_index_unreadable')
  }
  const opened = [...orcaProfilesOpenedThisRun(), ...openedProfileIds]
  const profile = index.profiles.find((candidate) => candidate.id === intent.profileId)
  const reason = orcaProfileDeleteBlockedReason(
    profile ?? { id: intent.profileId, kind: 'local' },
    index.activeProfileId,
    opened
  )
  if (reason) {
    throw new Error(`orca_profile_delete_blocked_${reason}`)
  }
  if (profile && !profileDeletionMatches(intent, profile)) {
    throw new Error('orca_profile_delete_profile_changed')
  }
  assertProfileBrowserPartitionsUnclaimed(
    userDataPath,
    intent.profileId,
    intent.partitions.map((partition) => partition.name),
    index.profiles
  )
  return index
}

function commitDeletionIndex(
  userDataPath: string,
  intent: ProfileDeletionIntent,
  openedProfileIds: readonly string[]
): void {
  const index = assertPendingProfileDeletionAllowed(userDataPath, intent, openedProfileIds)
  const path = getOrcaProfileIndexPath(userDataPath)
  writeProfileIndex(path, {
    ...index,
    profiles: index.profiles.filter((profile) => profile.id !== intent.profileId)
  })
  // The journal remains authoritative until BOTH index copies durably relinquish ownership.
  writeRollingFileBackup(path, `${path}.bak`)
  fsyncFileSync(`${path}.bak`)
  bestEffortFsyncDirectorySync(userDataPath)
}

export async function finishProfileDeletion(
  userDataPath: string,
  intent: ProfileDeletionIntent,
  openedProfileIds: readonly string[] = []
): Promise<void> {
  const current = readProfileDeletionIntents(userDataPath).find(
    (entry) => entry.profileId === intent.profileId
  )
  if (!current) {
    return
  }
  if (JSON.stringify(current) !== JSON.stringify(intent)) {
    throw new Error('orca_profile_delete_intent_changed')
  }
  assertPendingProfileDeletionAllowed(userDataPath, intent, openedProfileIds)
  const source = getOrcaProfileDirectory(intent.profileId, userDataPath)
  const retired = join(getOrcaProfilesDirectory(userDataPath), profileDeletionTombstoneName(intent))
  const sourceExists = assertProfileDeletionDirectoryIdentity(
    userDataPath,
    source,
    intent.directoryIdentity
  )
  const retiredExists = assertProfileDeletionDirectoryIdentity(
    userDataPath,
    retired,
    intent.directoryIdentity
  )
  if (sourceExists && retiredExists) {
    throw new Error('orca_profile_delete_directory_conflict')
  }
  for (const partition of intent.partitions) {
    assertProfileDeletionDirectoryIdentity(
      userDataPath,
      join(userDataPath, 'Partitions', partition.name),
      partition.identity
    )
  }
  commitDeletionIndex(userDataPath, intent, openedProfileIds)
  if (sourceExists) {
    await rename(source, retired)
    bestEffortFsyncDirectorySync(getOrcaProfilesDirectory(userDataPath))
  }
  assertPendingProfileDeletionAllowed(userDataPath, intent, openedProfileIds)
  if (assertProfileDeletionDirectoryIdentity(userDataPath, retired, intent.directoryIdentity)) {
    await rm(retired, { recursive: true, force: true })
    bestEffortFsyncDirectorySync(getOrcaProfilesDirectory(userDataPath))
  }
  for (const partition of intent.partitions) {
    assertPendingProfileDeletionAllowed(userDataPath, intent, openedProfileIds)
    const path = join(userDataPath, 'Partitions', partition.name)
    if (assertProfileDeletionDirectoryIdentity(userDataPath, path, partition.identity)) {
      await rm(path, { recursive: true, force: true })
      bestEffortFsyncDirectorySync(join(userDataPath, 'Partitions'))
    }
  }
  commitDeletionIndex(userDataPath, intent, openedProfileIds)
  removeProfileDeletionIntent(userDataPath, intent)
}

export async function recoverPendingProfileDeletions(userDataPath: string): Promise<string[]> {
  const completed: string[] = []
  for (const intent of readProfileDeletionIntents(userDataPath)) {
    try {
      await runExclusiveProfileStoreOperation(() => finishProfileDeletion(userDataPath, intent))
      completed.push(profileDeletionTombstoneName(intent))
    } catch (error) {
      console.warn(
        `[orca-profiles] Profile deletion remains pending for ${intent.profileId}:`,
        error
      )
    }
  }
  return completed
}
