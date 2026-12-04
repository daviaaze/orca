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
import { resolveProfileLaunchSelection } from './profile-launch-selection'
import { promptForMissingProfile } from './profile-launch-dialogs'
import {
  assertManagedProfileSelection,
  initializeManagedPolicy,
  isManagedPolicyInitialized
} from '../../orca-profiles/managed-policy/managed-policy-state'
import {
  createProfileStateStoreForStartup,
  type ProfileStateStartupAuthorityOptions
} from '../../persistence/profile-state/startup/profile-state-startup-authority'
import type { Store } from '../../persistence/loading-store/store'
import { captureProfileStore } from '../../persistence/loading-store/store-swap'
import { mainProcessState } from '../main-process-state'

/** Called under the store lock, before any profile store opens. */
export async function applyProfileLaunchOverride(
  userDataPath: string,
  argv: readonly string[] = process.argv
): Promise<ActiveOrcaProfileState> {
  await initializeProfileDeletionIndexState(userDataPath)
  const index = await readProfileIndexAsync(getOrcaProfileIndexPath(userDataPath))
  const requestedProfileId = await resolveProfileLaunchSelection(
    argv,
    index,
    promptForMissingProfile
  )
  if (requestedProfileId !== undefined) {
    if (!isManagedPolicyInitialized()) {
      await initializeManagedPolicy()
    }
    const target = index?.profiles.find((profile) => profile.id === requestedProfileId)
    assertManagedProfileSelection(target)
    if (!target && index !== null) {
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

/** Speculative and retired writers must not announce that the published profile stopped saving. */
export async function createActiveProfileStateStore(options: ProfileStateStartupAuthorityOptions) {
  let owner: Store | undefined
  const result = await createProfileStateStoreForStartup({
    ...options,
    onPersistenceFailure: (error) => {
      const active = mainProcessState.store
      if (owner && active && captureProfileStore(active) === owner) {
        options.onPersistenceFailure?.(error)
      }
    }
  })
  owner = result.store
  return result
}
