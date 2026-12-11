import type { Store } from '../../persistence/loading-store/store'
import type { ActiveOrcaProfileState } from '../../orca-profiles/profile-index-store'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { createProfileStateStoreForStartup } from '../../persistence/profile-state/startup/profile-state-startup-authority'
import { makeSwappableStore } from '../../persistence/loading-store/store-swap'
import * as activation from '../../window/activation/foreground-activation-policy'
import { mainProcessState as state } from '../main-process-state'
import { reportProfileStateWriteFailure } from './profile-state-write-failure'
import { reportProfileStateSaveDelay } from './profile-state-save-delay'

export async function createSwappableProfileStore(profile: ActiveOrcaProfileState): Promise<Store> {
  const profileState = await createProfileStateStoreForStartup({
    userDataPath: getProfileUserDataPath(),
    dataFile: profile.dataFile,
    databaseFile: profile.stateDatabaseFile,
    profileId: profile.profile.id,
    runtime: 'desktop',
    onboardingAgentSurfaceLaunch: activation.isBackgroundLaunch() ? 'background' : 'interactive',
    initializeHomeWorkspace: !state.isServeMode,
    storageAuthority: state.isServeMode ? 'runtime' : 'desktop',
    onPersistenceFailure: reportProfileStateWriteFailure,
    onPersistenceSaveDelayChanged: reportProfileStateSaveDelay
  })
  state.profileStateStartup = {
    backend: profileState.backend,
    classification: profileState.classification,
    runtime: 'desktop',
    migrated: profileState.migrated
  }
  return makeSwappableStore(profileState.store)
}
