import {
  getOrcaProfileListState,
  readPublishedProfileIndex,
  setActiveOrcaProfile,
  type ActiveOrcaProfileState
} from '../../orca-profiles/profile-index-store'
import {
  getOrcaProfileDataFile,
  getOrcaProfileIndexPath,
  getOrcaProfileStateDatabaseFile,
  getProfileUserDataPath
} from '../../orca-profiles/profile-storage-paths'
import { markOrcaProfileOpenedThisRun } from '../../orca-profiles/profiles-opened-this-run'
import { createActiveProfileStateStore } from './active-profile-state-store'
import {
  flushActiveProfileBeforeFileMutation,
  flushActiveProfileBeforeRelaunch,
  withinProfilePersistenceDeadline
} from '../../orca-profiles/storage/profile-persistence-deadline'
import type { ProfileStateMaintenance } from '../../persistence/loading-store/profile-writing/profile-state-authority'
import { runExclusiveProfileStoreOperation } from './profile-store-exclusion'
import { captureProfileStore, swapStore } from '../../persistence/loading-store/store-swap'
import { mainProcessState as state } from '../main-process-state'
import { reportProfileStateWriteFailure } from './profile-state-write-failure'
import { reportProfileStateSaveDelay } from './profile-state-save-delay'
import { drainProfileWindows } from './profile-window-drain'
import {
  navigateCommittedProfileWindows,
  navigateRestoredProfileWindows
} from './profile-window-navigation'
import { prepareProfileNativeState } from './profile-native-state'
import { applyElectronProxySettings } from '../../network/proxy-settings'
import { pauseMainProcessConnectorForProfileSwitch } from '../cloud-startup/main-process-connector-startup'
import { pauseProfileOperations } from '../../persistence/loading-store/profile-operation-admission'
import {
  browserProfileOperationsAllowed,
  hasBrowserProfileOwner,
  pauseBrowserProfileOperations,
  type BrowserProfileOperationBarrier
} from '../../browser/sessions/browser-profile-admission'
import type { BrowserProfileCutover } from '../../browser/sessions/browser-profile-cutover'
import {
  getProfileStoreRetirement,
  recoverPendingProfileProjectMoves,
  trackRetiringProfileStore
} from '../../orca-profiles/project-transfer/profile-project-move-intent'
import { assertManagedProfileSelection } from '../../orca-profiles/managed-policy/managed-policy-state'
import { initializeTeamCapabilities } from '../../orca-profiles/cloud-auth/initialize-team-capabilities'

export type SwapActiveProfileOptions = {
  /** Must not set quitting/shutdown state; this process stays alive. */
  onBeforeSwap?: () => void | Promise<void>
}

/** Outgoing daemon PTYs stay detached; browser ownership is prepared under its own admission fence. */
export function swapActiveProfile(
  newProfileId: string,
  options: SwapActiveProfileOptions = {}
): Promise<void> {
  return runExclusiveProfileStoreOperation(() => doSwap(newProfileId, options))
}

async function doSwap(newProfileId: string, options: SwapActiveProfileOptions): Promise<void> {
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
  const { profiles, activeProfileId } = getOrcaProfileListState()
  if (activeProfileId === newProfileId) {
    return
  }
  const target = profiles.find((profile) => profile.id === newProfileId)
  assertManagedProfileSelection(target)
  if (!target) {
    throw new Error(`[profile-swap] unknown target profile: ${newProfileId}`)
  }
  const userDataPath = getProfileUserDataPath()
  recoverPendingProfileProjectMoves(userDataPath, newProfileId, {
    liveProfileIds: new Set([outgoing.profile.id])
  })
  const retirement = getProfileStoreRetirement(newProfileId)
  if (retirement) {
    await withinProfilePersistenceDeadline(() => retirement)
  }
  await flushActiveProfileBeforeRelaunch(currentStore)
  await withinProfilePersistenceDeadline(async () => {
    await options.onBeforeSwap?.()
  })
  // A failed speculative open can retain handles too, so protect both profiles before opening it.
  markOrcaProfileOpenedThisRun(activeProfileId)
  markOrcaProfileOpenedThisRun(newProfileId)
  const destination = await withinProfilePersistenceDeadline((signal) =>
    createActiveProfileStateStore({
      userDataPath,
      dataFile: getOrcaProfileDataFile(newProfileId, userDataPath),
      databaseFile: getOrcaProfileStateDatabaseFile(newProfileId, userDataPath),
      profileId: newProfileId,
      deferProfileBindings: true,
      runtime: 'desktop',
      initializeHomeWorkspace: !state.isServeMode,
      storageAuthority: state.isServeMode ? 'runtime' : 'desktop',
      onPersistenceFailure: reportProfileStateWriteFailure,
      onPersistenceSaveDelayChanged: reportProfileStateSaveDelay,
      signal
    })
  )
  const incoming: ActiveOrcaProfileState = {
    index: { ...outgoing.index, activeProfileId: newProfileId, profiles },
    profile: target,
    dataFile: getOrcaProfileDataFile(newProfileId, userDataPath),
    stateDatabaseFile: getOrcaProfileStateDatabaseFile(newProfileId, userDataPath),
    profileDirectory: destination.store.getProfileStorageDirectory()
  }
  let committed = false
  let warning = false
  let maintenance: ProfileStateMaintenance | undefined
  let releaseWindows: ((committed?: boolean) => void) | undefined
  let resumeConnector: (() => void) | undefined
  let resumeProfileOperations: (() => void) | undefined
  let rollbackFailure: Error | undefined
  let swapFailure: unknown
  let browserOperations: BrowserProfileOperationBarrier | undefined
  let browserCutover: BrowserProfileCutover | undefined
  let browserReady = true
  let storeReady = true
  let profileOwnerConfirmed = true
  const reportCompletionFailure = (error: unknown): void => {
    warning = true
    console.warn('[profile-swap] Profile committed; some services need a restart:', error)
  }
  try {
    const applyNativeState = await withinProfilePersistenceDeadline(() =>
      prepareProfileNativeState(incoming, destination.store.getSettings(), userDataPath)
    )
    releaseWindows = await drainProfileWindows()
    resumeConnector = await pauseMainProcessConnectorForProfileSwitch()
    const operations = pauseProfileOperations()
    resumeProfileOperations = operations.resume
    if (hasBrowserProfileOwner()) {
      browserReady = false
      browserOperations = pauseBrowserProfileOperations()
      // Persistence-only startup must not instantiate Electron's browser singleton graph.
      const { BrowserProfileCutover } =
        await import('../../browser/sessions/browser-profile-cutover')
      browserCutover = new BrowserProfileCutover(
        browserOperations,
        () => currentStore.getSettings(),
        state.core.runtime,
        operations.drained
      )
      const browser = browserCutover
      await withinProfilePersistenceDeadline(() =>
        browser.prepare(
          { orcaProfileId: newProfileId, profileDirectory: incoming.profileDirectory },
          destination.store.getSettings(),
          destination.store
        )
      )
    }
    await withinProfilePersistenceDeadline(() => operations.drained)
    await flushActiveProfileBeforeRelaunch(currentStore)
    maintenance = await flushActiveProfileBeforeFileMutation(currentStore)
    storeReady = false
    // Autonomous mutators may still finish after maintenance's final capture.
    if (currentStore.hasUnpersistedChanges()) {
      throw new Error('orca_profile_changed_during_cutover')
    }
    if (state.isQuitting) {
      throw new Error('orca_profile_switch_quitting')
    }
    // No await separates the irreversible disk owner and all in-process ownership.
    const active = setActiveOrcaProfile(newProfileId, userDataPath)
    committed = true
    storeReady = false
    incoming.index.activeProfileId = active.activeProfileId
    incoming.index.profiles = active.profiles
    incoming.profile = active.profiles.find((profile) => profile.id === newProfileId)!
    state.activeOrcaProfile = incoming
    swapStore(destination.store)
    destination.store.restoreProfilePaneIdentity()
    storeReady = true
    browserCutover?.publish()
    browserReady = true
    // Managed auth stays fenced until destination membership and offline-grace capabilities are known.
    await withinProfilePersistenceDeadline(() =>
      initializeTeamCapabilities(userDataPath, incoming.profile)
    )
    applyNativeState()
  } catch (error) {
    if (!committed) {
      swapFailure = error
    } else {
      reportCompletionFailure(error)
    }
  } finally {
    if (!committed) {
      if (maintenance) {
        const paused = maintenance
        try {
          await withinProfilePersistenceDeadline(() => paused.resume())
          storeReady = true
        } catch (error) {
          rollbackFailure = new Error('orca_profile_rollback_failed', { cause: error })
          reportProfileStateWriteFailure(rollbackFailure)
        }
      }
      if (browserCutover) {
        try {
          const browser = browserCutover
          await withinProfilePersistenceDeadline(() => browser.restore())
          browserReady = true
        } catch (error) {
          rollbackFailure = new Error('orca_browser_profile_rollback_failed_restart_required', {
            cause: error
          })
          console.error('[profile-swap] Browser remains fenced pending restart:', rollbackFailure)
        }
      } else {
        browserReady = true
      }
      await withinProfilePersistenceDeadline(() =>
        destination.store.abortProfileWritesAsync()
      ).catch((error: unknown) =>
        console.error('[profile-swap] Speculative writer abort failed:', error)
      )
    }
    const expectedStore = committed ? destination.store : currentStore
    const expectedProfileId = committed ? newProfileId : outgoing.profile.id
    // Read-only proof: an unreadable primary is not permission to recover a backup and unpause.
    const publishedIndex = await readPublishedProfileIndex(
      getOrcaProfileIndexPath(userDataPath)
    ).catch((error: unknown) => {
      console.error('[profile-swap] Cannot confirm the published profile owner:', error)
      return null
    })
    const canResumeProfile =
      storeReady &&
      captureProfileStore(state.store!) === expectedStore &&
      state.activeOrcaProfile?.profile.id === expectedProfileId &&
      publishedIndex?.activeProfileId === expectedProfileId
    profileOwnerConfirmed = canResumeProfile
    if (canResumeProfile && browserReady) {
      if (browserCutover) {
        browserCutover.resume()
      } else {
        browserOperations?.resume()
      }
    }
    if (canResumeProfile) {
      resumeProfileOperations?.()
    }
    try {
      if (canResumeProfile) {
        resumeConnector?.()
      }
    } catch (error) {
      if (committed) {
        reportCompletionFailure(error)
      } else {
        console.error('[profile-swap] Failed to resume the outgoing connector:', error)
      }
    }
    try {
      if (canResumeProfile) {
        releaseWindows?.(committed)
      }
      if (
        !committed &&
        canResumeProfile &&
        browserReady &&
        browserCutover?.recreateOutgoingWindows
      ) {
        navigateRestoredProfileWindows()
      }
    } catch (error) {
      if (committed) {
        reportCompletionFailure(error)
      } else {
        console.error('[profile-swap] Failed to release the outgoing windows:', error)
      }
    }
    if (committed) {
      // A browser-only failure must not strand unrelated windows on the outgoing store.
      if (canResumeProfile) {
        navigateCommittedProfileWindows(warning)
      }
      void trackRetiringProfileStore(
        outgoing.profile.id,
        withinProfilePersistenceDeadline(() => currentStore.freezeWritesAsync()).catch(
          async (error: unknown) => {
            reportCompletionFailure(error)
            await withinProfilePersistenceDeadline(() => currentStore.abortProfileWritesAsync())
          }
        )
      ).catch(reportCompletionFailure)
      if (!browserCutover) {
        void withinProfilePersistenceDeadline(() =>
          applyElectronProxySettings(destination.store.getSettings())
        ).catch(reportCompletionFailure)
      }
    }
  }
  if (!committed) {
    throw rollbackFailure ?? swapFailure
  }
  if (!profileOwnerConfirmed) {
    throw new Error('orca_profile_owner_unconfirmed_restart_required')
  }
}
