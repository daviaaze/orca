import {
  getProfileUserDataPath,
  initOrcaProfilePaths
} from '../../orca-profiles/profile-storage-paths'
import { recoverPendingProfileProjectMoves } from '../../orca-profiles/project-transfer/profile-project-move-intent'
import { sweepDeletedProfileTombstones } from '../../orca-profiles/storage/profile-tombstone-sweep'
import { getActiveProfileStateLocation } from '../../persistence/profile-state/offline-access/profile-state-active-location'

export function initializeProfileStorageForPreflight(): void {
  initOrcaProfilePaths()
  // Recover moves before Store opens either profile so no reader sees half-committed ownership.
  const userDataPath = getProfileUserDataPath()
  recoverPendingProfileProjectMoves(
    userDataPath,
    getActiveProfileStateLocation(userDataPath)?.profileId
  )
  // Finish interrupted deletes without blocking startup.
  void sweepDeletedProfileTombstones(userDataPath)
}
