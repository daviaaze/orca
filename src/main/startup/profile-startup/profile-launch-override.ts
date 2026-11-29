import {
  getOrcaProfileListState,
  setActiveOrcaProfile
} from '../../orca-profiles/profile-index-store'
import { recoverPendingProfileProjectMoves } from '../../orca-profiles/project-transfer/profile-project-move-intent'
import { readRequestedOrcaProfileId } from './profile-launch-request'

/** Called under the store lock, before any profile store opens. */
export function applyProfileLaunchOverride(
  userDataPath: string,
  argv: readonly string[] = process.argv
): string | undefined {
  const requestedProfileId = readRequestedOrcaProfileId(argv)
  if (requestedProfileId === undefined) {
    return undefined
  }
  const { activeProfileId, profiles } = getOrcaProfileListState(userDataPath)
  if (!profiles.some((profile) => profile.id === requestedProfileId)) {
    throw new Error(`Unknown --orca-profile: ${requestedProfileId}`)
  }
  try {
    recoverPendingProfileProjectMoves(userDataPath, requestedProfileId)
  } catch (error) {
    throw new Error(`Cannot open --orca-profile=${requestedProfileId}: ${String(error)}`, {
      cause: error
    })
  }
  if (requestedProfileId !== activeProfileId) {
    setActiveOrcaProfile(requestedProfileId, userDataPath)
  }
  return requestedProfileId
}
