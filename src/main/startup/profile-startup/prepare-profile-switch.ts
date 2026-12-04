import type { ActiveOrcaProfileState } from '../../orca-profiles/profile-index-store'
import type { OrcaProfileListState } from '../../../shared/orca-profiles/orca-profiles'
import {
  getOrcaProfileDataFile,
  getOrcaProfileStateDatabaseFile,
  getProfileUserDataPath
} from '../../orca-profiles/profile-storage-paths'
import { markOrcaProfileOpenedThisRun } from '../../orca-profiles/profiles-opened-this-run'
import { createActiveProfileStateStore } from './profile-startup-state'
import { captureProfileStore } from '../../persistence/loading-store/store-swap'
import { mainProcessState as state } from '../main-process-state'
import { reportProfileStateWriteFailure } from './profile-state-write-failure'
import { reportProfileStateSaveDelay } from './profile-state-save-delay'
import { browserProfileOperationsAllowed } from '../../browser/sessions/browser-profile-admission'
import {
  getProfileStoreRetirement,
  recoverPendingProfileProjectMoves
} from '../../orca-profiles/project-transfer/profile-project-move-intent'
import { assertManagedProfileSelection } from '../../orca-profiles/managed-policy/managed-policy-state'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import type { ProfileSwitchBudget } from './profile-switch-budget'
import type { SwapActiveProfileOptions } from './swap-active-profile'
import type { Store } from '../../persistence/loading-store/store'

export async function prepareProfileSwitch(
  newProfileId: string,
  options: SwapActiveProfileOptions,
  budget: ProfileSwitchBudget,
  list: OrcaProfileListState,
  captureDestination: (store: Store) => void
) {
  const currentStore = state.store && captureProfileStore(state.store)
  const outgoing = state.activeOrcaProfile
  if (!currentStore || !outgoing) {
    throw new Error('[profile-swap] store not initialized')
  }
  if (state.isQuitting) {
    throw new Error('orca_profile_switch_quitting')
  }
  if (!browserProfileOperationsAllowed()) {
    throw new Error('orca_browser_profile_switch_pending')
  }
  const { profiles, activeProfileId } = list
  if (activeProfileId === newProfileId) {
    return null
  }
  const target = profiles.find((profile) => profile.id === newProfileId)
  assertManagedProfileSelection(target)
  if (!target) {
    throw new Error(`[profile-swap] unknown target profile: ${newProfileId}`)
  }
  const userDataPath = getProfileUserDataPath()
  recoverPendingProfileProjectMoves(userDataPath, newProfileId, {
    liveProfileIds: new Set([outgoing.profile.id]),
    liveSource: () =>
      currentStore.getProfileId() === outgoing.profile.id
        ? { profileId: outgoing.profile.id, repos: currentStore.getRepos() }
        : undefined
  })
  const retirement = getProfileStoreRetirement(newProfileId)
  if (retirement) {
    await budget.run(() => retirement)
  }
  await budget.run((signal) => currentStore.flushPendingOrThrowAsync({ signal }))
  await budget.run(async () => {
    await options.onBeforeSwap?.()
  })
  // A failed speculative open can retain handles too, so protect both profiles before opening it.
  markOrcaProfileOpenedThisRun(activeProfileId)
  markOrcaProfileOpenedThisRun(newProfileId)
  const destination = await budget.run(
    (signal) =>
      createActiveProfileStateStore({
        userDataPath,
        dataFile: getOrcaProfileDataFile(newProfileId, userDataPath),
        databaseFile: getOrcaProfileStateDatabaseFile(newProfileId, userDataPath),
        profileId: newProfileId,
        deferProfileBindings: true,
        runtime: 'desktop',
        initializeHomeWorkspace: !state.isServeMode,
        onboardingAgentSurfaceLaunch: isBackgroundLaunch() ? 'background' : 'interactive',
        storageAuthority: state.isServeMode ? 'runtime' : 'desktop',
        onPersistenceFailure: reportProfileStateWriteFailure,
        onPersistenceSaveDelayChanged: reportProfileStateSaveDelay,
        signal
      }),
    (destination) => captureDestination(destination.store)
  )
  const incoming: ActiveOrcaProfileState = {
    index: { ...outgoing.index, activeProfileId: newProfileId, profiles },
    profile: target,
    dataFile: getOrcaProfileDataFile(newProfileId, userDataPath),
    stateDatabaseFile: getOrcaProfileStateDatabaseFile(newProfileId, userDataPath),
    profileDirectory: destination.store.getProfileStorageDirectory()
  }
  return { currentStore, outgoing, destination, incoming, userDataPath }
}
