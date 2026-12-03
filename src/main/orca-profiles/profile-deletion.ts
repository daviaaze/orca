import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { OrcaProfileListState } from '../../shared/orca-profiles/orca-profiles'
import { orcaProfileDeleteBlockedReason } from '../../shared/orca-profiles/orca-profile-edits'
import { loadOrCreateProfileIndex } from './profile-index-store'
import {
  getOrcaProfileDirectory,
  getOrcaProfileIndexPath,
  getProfileUserDataPath
} from './profile-storage-paths'
import { orcaProfilesOpenedThisRun } from './profiles-opened-this-run'
import { recoverPendingProfileProjectMoves } from './project-transfer/profile-project-move-intent'
import {
  listOrcaProfileBrowserStorageDirectories,
  assertProfileBrowserPartitionsUnclaimed
} from './storage/profile-browser-storage-directories'
import {
  assertDeletableProfileId,
  persistProfileDeletionIntent,
  profileDeletionDigest,
  readProfileDeletionIntents,
  type ProfileDeletionIntent
} from './storage/profile-deletion-intent'
import {
  assertProfileDeletionDirectoryIdentity,
  assertProfileDeletionIndexPaths,
  profileDeletionDirectoryIdentity
} from './storage/profile-deletion-paths'
import { finishProfileDeletion } from './storage/profile-deletion-recovery'

export type DeleteOrcaProfileOptions = {
  userDataPath?: string
  openedThisRunProfileIds?: readonly string[]
}

/** Project folders, worktrees and unattributed daemon terminals are never removed. */
export async function deleteOrcaProfile(
  profileId: string,
  options: DeleteOrcaProfileOptions = {}
): Promise<OrcaProfileListState> {
  assertDeletableProfileId(profileId)
  const userDataPath = options.userDataPath ?? getProfileUserDataPath()
  assertProfileDeletionIndexPaths(userDataPath, getOrcaProfileIndexPath(userDataPath))
  const opened = options.openedThisRunProfileIds ?? []
  const pending = readProfileDeletionIntents(userDataPath).find(
    (intent) => intent.profileId === profileId
  )
  if (pending) {
    await finishProfileDeletion(userDataPath, pending, opened)
    const { activeProfileId, profiles } = loadOrCreateProfileIndex(userDataPath)
    return { activeProfileId, profiles }
  }
  const index = loadOrCreateProfileIndex(userDataPath)
  const profile = index.profiles.find((candidate) => candidate.id === profileId)
  if (!profile) {
    throw new Error('unknown_orca_profile')
  }
  const reason = orcaProfileDeleteBlockedReason(profile, index.activeProfileId, [
    ...opened,
    ...orcaProfilesOpenedThisRun()
  ])
  if (reason) {
    throw new Error(`orca_profile_delete_blocked_${reason}`)
  }
  // A rejected move recovery must leave index ownership and deletion intent untouched.
  recoverPendingProfileProjectMoves(userDataPath, profileId, {
    liveProfileIds: new Set([index.activeProfileId])
  })
  const profileDirectory = getOrcaProfileDirectory(profileId, userDataPath)
  const directoryIdentity = profileDeletionDirectoryIdentity(userDataPath, profileDirectory)
  const directories = await listOrcaProfileBrowserStorageDirectories(
    profileId,
    profileDirectory,
    userDataPath
  )
  // Discovery yields: never overwrite an intervening create, rename, sign-in or switch.
  const latest = loadOrCreateProfileIndex(userDataPath)
  const current = latest.profiles.find((candidate) => candidate.id === profileId)
  if (!current) {
    throw new Error('unknown_orca_profile')
  }
  const blocked = orcaProfileDeleteBlockedReason(current, latest.activeProfileId, [
    ...opened,
    ...orcaProfilesOpenedThisRun()
  ])
  if (blocked) {
    throw new Error(`orca_profile_delete_blocked_${blocked}`)
  }
  if (profileDeletionDigest(current) !== profileDeletionDigest(profile)) {
    throw new Error('orca_profile_delete_profile_changed')
  }
  assertProfileDeletionDirectoryIdentity(userDataPath, profileDirectory, directoryIdentity)
  assertProfileBrowserPartitionsUnclaimed(
    userDataPath,
    profileId,
    directories.map((path) => basename(path)),
    latest.profiles
  )
  const intent: ProfileDeletionIntent = {
    version: 1,
    profileId,
    profileDigest: profileDeletionDigest(current),
    createdAt: current.createdAt,
    retiredSuffix: `${Date.now()}-${randomUUID()}`,
    directoryIdentity,
    partitions: directories.map((path) => ({
      name: basename(path),
      identity: profileDeletionDirectoryIdentity(userDataPath, path)
    }))
  }
  persistProfileDeletionIntent(userDataPath, intent)
  await finishProfileDeletion(userDataPath, intent, opened)
  const { activeProfileId, profiles } = loadOrCreateProfileIndex(userDataPath)
  return { activeProfileId, profiles }
}
