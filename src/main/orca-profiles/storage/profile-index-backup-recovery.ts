import {
  DEFAULT_LOCAL_ORCA_PROFILE_ID,
  type OrcaProfileSummary
} from '../../../shared/orca-profiles/orca-profiles'
import { getOrcaProfileDirectory } from '../profile-storage-paths'
import { profileDeletionDirectoryIdentity } from './profile-deletion-paths'
import type { ProfileDeletionIntent } from './profile-deletion-intent'

/**
 * The profiles a backup index may bring back when the primary index is unreadable. The backup is
 * written before the index it backs up is replaced, so it can still list a profile that a later
 * delete removed. A profile whose directory is gone was deleted (or never had data to recover), so
 * it is not recovered. The default profile is never deletable, so it is always kept.
 */
export function recoverableBackupProfiles(
  profiles: readonly OrcaProfileSummary[],
  userDataPath: string,
  intents: readonly ProfileDeletionIntent[] = []
): OrcaProfileSummary[] {
  return profiles.filter(
    (profile) =>
      profile.id === DEFAULT_LOCAL_ORCA_PROFILE_ID ||
      intents.some((intent) => intent.profileId === profile.id) ||
      profileDeletionDirectoryIdentity(
        userDataPath,
        getOrcaProfileDirectory(profile.id, userDataPath)
      ) !== null
  )
}
