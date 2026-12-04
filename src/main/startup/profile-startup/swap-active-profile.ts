import {
  getOrcaProfileListState,
  readPublishedProfileIndex,
  setActiveOrcaProfile
} from '../../orca-profiles/profile-index-store'
import { getOrcaProfileIndexPath } from '../../orca-profiles/profile-storage-paths'
import { withinProfilePersistenceDeadline } from '../../orca-profiles/storage/profile-persistence-deadline'
import type { ProfileStateMaintenance } from '../../persistence/loading-store/profile-writing/profile-state-authority'
import { runExclusiveProfileStoreOperation } from './profile-store-exclusion'
import { captureProfileStore, swapStore } from '../../persistence/loading-store/store-swap'
import { mainProcessState as state } from '../main-process-state'
import { reportProfileStateWriteFailure } from './profile-state-write-failure'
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
  hasBrowserProfileOwner,
  pauseBrowserProfileOperations,
  type BrowserProfileOperationBarrier
} from '../../browser/sessions/browser-profile-admission'
import type { BrowserProfileCutover } from '../../browser/sessions/browser-profile-cutover'
import { ProfileSwitchBudget } from './profile-switch-budget'
import { retireOutgoingProfileStore } from './profile-retirement'
import { prepareProfileSwitch } from './prepare-profile-switch'
import { requireProfileBrowserRestart } from './profile-switch-health'

/** Must not set quitting/shutdown state; this process stays alive. */
export type SwapActiveProfileOptions = {
  onBeforeSwap?: () => void | Promise<void>
  signal?: AbortSignal
}

/** Outgoing daemon PTYs stay detached; browser ownership is prepared under its own admission fence. */
export function swapActiveProfile(
  newProfileId: string,
  options: SwapActiveProfileOptions = {}
): Promise<void> {
  return runExclusiveProfileStoreOperation(async () => {
    const list = getOrcaProfileListState()
    const target = list.profiles.find((profile) => profile.id === newProfileId)
    const budget = new ProfileSwitchBudget(newProfileId, target?.name ?? '', options.signal)
    try {
      const prepared = await prepareProfileSwitch(newProfileId, options, budget, list)
      if (!prepared) {
        return
      }
      const { currentStore, outgoing, destination, incoming, userDataPath } = prepared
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
        const applyNativeState = await budget.run(() =>
          prepareProfileNativeState(incoming, destination.store.getSettings(), userDataPath)
        )
        releaseWindows = await drainProfileWindows(budget)
        resumeConnector = await budget.run(() => pauseMainProcessConnectorForProfileSwitch())
        const operations = pauseProfileOperations()
        resumeProfileOperations = operations.resume
        budget.phase('browser')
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
          await budget.run(() =>
            browser.prepare(
              { orcaProfileId: newProfileId, profileDirectory: incoming.profileDirectory },
              destination.store.getSettings(),
              destination.store
            )
          )
        }
        await budget.run(() => operations.drained)
        await budget.run((signal) => currentStore.flushPendingOrThrowAsync({ signal }))
        maintenance = await budget.run((signal) =>
          currentStore.beginProfileMaintenance({ signal }).then(async (handle) => {
            if (signal.aborted) {
              await handle.resume()
              throw new Error('orca_profile_persistence_timeout')
            }
            return handle
          })
        )
        storeReady = false
        // Autonomous mutators may still finish after maintenance's final capture.
        if (currentStore.hasUnpersistedChanges()) {
          throw new Error('orca_profile_changed_during_cutover')
        }
        if (state.isQuitting) {
          throw new Error('orca_profile_switch_quitting')
        }
        budget.checkpoint()
        // No await separates the irreversible disk owner and all in-process ownership.
        const active = setActiveOrcaProfile(newProfileId, userDataPath)
        committed = true
        budget.commit()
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
              await budget.run(() => paused.resume(), true)
              storeReady = true
            } catch (error) {
              rollbackFailure = new Error('orca_profile_rollback_failed', { cause: error })
              reportProfileStateWriteFailure(rollbackFailure)
            }
          }
          if (browserCutover) {
            try {
              const browser = browserCutover
              await budget.run(() => browser.restore(), true)
              browserReady = true
            } catch (error) {
              rollbackFailure = new Error('orca_browser_profile_rollback_failed_restart_required', {
                cause: error
              })
              console.error(
                '[profile-swap] Browser remains fenced pending restart:',
                rollbackFailure
              )
              requireProfileBrowserRestart()
            }
          } else {
            browserReady = true
          }
          await budget
            .run(() => destination.store.abortProfileWritesAsync(), true)
            .catch((error: unknown) =>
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
          retireOutgoingProfileStore(outgoing.profile.id, currentStore, reportCompletionFailure)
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
    } finally {
      budget.finish()
    }
  })
}
