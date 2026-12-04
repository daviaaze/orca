import {
  DEFAULT_LOCAL_ORCA_PROFILE_ID,
  type OrcaProfileIndex
} from '../../../shared/orca-profiles/orca-profiles'
import { readRequestedOrcaProfileId } from './profile-launch-request'

import { ProfileLaunchCancelledError } from './profile-launch-cancellation'

/** Decide only: the caller must still validate policy and recover before publishing selection. */
export async function resolveProfileLaunchSelection(
  argv: readonly string[],
  index: OrcaProfileIndex | null,
  chooseDefault: () => Promise<boolean>
): Promise<string | undefined> {
  let requested: string | undefined
  try {
    requested = readRequestedOrcaProfileId(argv)
  } catch {
    if (!(await chooseDefault())) {
      throw new ProfileLaunchCancelledError()
    }
    return DEFAULT_LOCAL_ORCA_PROFILE_ID
  }
  if (requested === undefined || index?.profiles.some((profile) => profile.id === requested)) {
    return requested
  }
  if (!(await chooseDefault())) {
    throw new ProfileLaunchCancelledError()
  }
  return DEFAULT_LOCAL_ORCA_PROFILE_ID
}
