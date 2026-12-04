import { readPublishedProfileIndex } from '../../orca-profiles/profile-index-store'
import {
  getOrcaProfileIndexPath,
  getProfileUserDataPath
} from '../../orca-profiles/profile-storage-paths'
import { runExclusiveProfileStoreOperation } from './profile-store-exclusion'
import { captureProfileStore } from '../../persistence/loading-store/store-swap'
import { mainProcessState as state } from '../main-process-state'
import { ProfileSwitchBudget } from './profile-switch-budget'
import { ProfileSwitchContext } from './profile-switch-context'
import { executeProfileSwitch } from './profile-switch-transaction'
import { completeProfileSwitch } from './profile-switch-completion'

/** Must not set quitting/shutdown state; this process stays alive. */
export type SwapActiveProfileOptions = {
  onBeforeSwap?: () => void | Promise<void>
  signal?: AbortSignal
  operationId?: string
}

/** The response is bounded, but every late resource/cleanup remains owned by the exclusive chain. */
export function swapActiveProfile(
  newProfileId: string,
  options: SwapActiveProfileOptions = {}
): Promise<void> {
  const response = Promise.withResolvers<void>()
  void runExclusiveProfileStoreOperation(async () => {
    const currentStore = state.store && captureProfileStore(state.store)
    const outgoing = state.activeOrcaProfile
    if (!currentStore || !outgoing) {
      throw new Error('[profile-swap] store not initialized')
    }
    const userDataPath = getProfileUserDataPath()
    const cachedName =
      outgoing.index.profiles.find((profile) => profile.id === newProfileId)?.name ?? ''
    const budget = new ProfileSwitchBudget(
      newProfileId,
      cachedName,
      options.signal,
      options.operationId,
      {
        request: () => currentStore.transitionProfileQuit('requested'),
        abandon: () => currentStore.transitionProfileQuit('abandoned')
      }
    )
    const context = new ProfileSwitchContext(
      newProfileId,
      currentStore,
      outgoing,
      userDataPath,
      budget,
      response.reject
    )
    try {
      try {
        // Switching must not repair an unreadable primary into permission to change its owner.
        const list = await budget.run(() =>
          readPublishedProfileIndex(getOrcaProfileIndexPath(userDataPath))
        )
        if (!list) {
          throw new Error('orca_profile_owner_unconfirmed_restart_required')
        }
        budget.progress.name =
          list.profiles.find((profile) => profile.id === newProfileId)?.name ?? ''
        budget.phase('saving')
        await executeProfileSwitch(context, options, list)
      } catch (error) {
        if (context.committed) {
          context.reportCompletionFailure(error)
        } else {
          context.forwardFailure = error
          budget.stopForward(error)
        }
      }
      await budget.completeCleanup(completeProfileSwitch(context), () => context.declareRecovery())
      if (!context.canResumeProfile) {
        context.declareRecovery()
        throw (
          context.rollbackFailure ??
          new Error(
            context.committed
              ? 'orca_profile_owner_unconfirmed_restart_required'
              : 'orca_profile_rollback_failed'
          )
        )
      }
      if (!context.committed && !context.alreadyActive) {
        throw context.rollbackFailure ?? context.forwardFailure
      }
      response.resolve()
    } finally {
      context.complete()
    }
  }).catch(response.reject)
  return response.promise
}
