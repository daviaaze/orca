import { readdir } from 'node:fs/promises'
import {
  ensureActiveOrcaProfile,
  readProfileIndexAsync,
  setActiveOrcaProfile,
  type ActiveOrcaProfileState
} from '../../orca-profiles/profile-index-store'
import {
  getOrcaProfileIndexPath,
  getOrcaProfileMoveIntentDirectory
} from '../../orca-profiles/profile-storage-paths'
import { recoverPendingProfileProjectMoves } from '../../orca-profiles/project-transfer/profile-project-move-intent'
import { initializeProfileDeletionIndexState } from '../../orca-profiles/storage/profile-deletion-index-state'
import { readRequestedOrcaProfileId } from './profile-launch-request'
import {
  assertManagedProfileSelection,
  initializeManagedPolicy,
  isManagedPolicyInitialized
} from '../../orca-profiles/managed-policy/managed-policy-state'

/** Called under the store lock, before any profile store opens. */
export async function applyProfileLaunchOverride(
  userDataPath: string,
  argv: readonly string[] = process.argv
): Promise<ActiveOrcaProfileState> {
  await initializeProfileDeletionIndexState(userDataPath)
  const requestedProfileId = readRequestedOrcaProfileId(argv)
  const index = await readProfileIndexAsync(getOrcaProfileIndexPath(userDataPath))
  if (requestedProfileId !== undefined) {
    if (!isManagedPolicyInitialized()) {
      await initializeManagedPolicy()
    }
    const target = index?.profiles.find((profile) => profile.id === requestedProfileId)
    assertManagedProfileSelection(target)
    if (!target) {
      throw new Error(`Unknown --orca-profile: ${requestedProfileId}`)
    }
  }
  let hasPendingProjectMoves = requestedProfileId !== undefined
  if (!hasPendingProjectMoves) {
    try {
      hasPendingProjectMoves = (
        await readdir(getOrcaProfileMoveIntentDirectory(userDataPath))
      ).some((name) => name.endsWith('.json'))
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
    }
  }
  try {
    if (hasPendingProjectMoves) {
      recoverPendingProfileProjectMoves(userDataPath, requestedProfileId ?? index?.activeProfileId)
    }
  } catch (error) {
    if (requestedProfileId === undefined) {
      throw error
    }
    throw new Error(`Cannot open --orca-profile=${requestedProfileId}: ${String(error)}`, {
      cause: error
    })
  }
  if (requestedProfileId !== undefined && requestedProfileId !== index?.activeProfileId) {
    setActiveOrcaProfile(requestedProfileId, userDataPath)
  }
  return ensureActiveOrcaProfile(userDataPath)
}
