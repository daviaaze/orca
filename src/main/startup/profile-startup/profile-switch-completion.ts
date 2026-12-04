import { captureProfileStore } from '../../persistence/loading-store/store-swap'
import { readPublishedProfileIndex } from '../../orca-profiles/profile-index-store'
import { getOrcaProfileIndexPath } from '../../orca-profiles/profile-storage-paths'
import { applyProfileSwitchProxy } from '../../browser/sessions/profile-switch-proxy'
import { mainProcessState as state } from '../main-process-state'
import { reportProfileStateWriteFailure } from './profile-state-write-failure'
import {
  navigateCommittedProfileWindows,
  navigateRestoredProfileWindows
} from './profile-window-navigation'
import { retireOutgoingProfileStore } from './profile-retirement'
import {
  clearProfileBrowserRestartAfterRecovery,
  requireProfileBrowserRestart
} from './profile-switch-health'
import type { ProfileSwitchContext } from './profile-switch-context'

async function restoreStore(context: ProfileSwitchContext): Promise<void> {
  if (context.budget.quitAbandoned) {
    return
  }
  if (!context.maintenance) {
    context.storeReady = context.currentStore.getProfilePersistenceDisposition() === 'writable'
    return
  }
  const maintenance = context.maintenance
  context.maintenance = undefined
  try {
    await maintenance.resume()
    context.storeReady = context.currentStore.getProfilePersistenceDisposition() === 'writable'
  } catch (error) {
    context.rollbackFailure = new Error('orca_profile_rollback_failed', { cause: error })
    if (!context.budget.quitting) {
      reportProfileStateWriteFailure(context.rollbackFailure)
    }
  }
}

async function retireDestination(context: ProfileSwitchContext): Promise<void> {
  if (!context.destination || context.destinationSettled) {
    return
  }
  try {
    await context.destination.abortProfileWritesAsync()
    context.destinationSettled = true
  } catch (error) {
    context.rollbackFailure = new Error('orca_profile_rollback_failed', { cause: error })
    console.error('[profile-swap] Speculative writer abort failed:', error)
  }
}

async function restoreContext(context: ProfileSwitchContext): Promise<void> {
  if (context.budget.quitting) {
    return
  }
  try {
    if (context.browserCutover) {
      await context.browserCutover.restoreContext()
      context.proxyReady = context.browserCutover.outgoingContextReady
    } else if (context.proxyChanged) {
      context.proxyReady = await applyProfileSwitchProxy(context.currentStore.getSettings())
    } else {
      // The admission barrier was acquired, but no app-wide proxy mutation has begun.
      context.proxyReady = true
    }
    if (!context.proxyReady) {
      throw new Error('orca_browser_profile_rollback_drain_failed')
    }
  } catch (error) {
    context.proxyReady = false
    context.rollbackFailure = new Error('orca_profile_rollback_failed', { cause: error })
    console.error('[profile-swap] Outgoing process context is not confirmed:', error)
  }
}

async function restoreBrowser(context: ProfileSwitchContext): Promise<void> {
  if (context.budget.quitting) {
    return
  }
  if (!context.browserCutover) {
    // An acquired admission barrier without a cutover has not retired any browser resource.
    context.browserReady = true
    return
  }
  try {
    await context.browserCutover.restore()
    context.browserReady = true
  } catch (error) {
    context.rollbackFailure = new Error('orca_browser_profile_rollback_failed_restart_required', {
      cause: error
    })
    console.error('[profile-swap] Browser remains fenced pending restart:', context.rollbackFailure)
    if (!context.budget.quitting) {
      requireProfileBrowserRestart()
    }
  }
}

async function releaseConfirmedOwner(context: ProfileSwitchContext): Promise<void> {
  if (context.budget.quitting) {
    return
  }
  const published = await readPublishedProfileIndex(
    getOrcaProfileIndexPath(context.userDataPath)
  ).catch((error: unknown) => {
    console.error('[profile-swap] Cannot confirm the published profile owner:', error)
    return null
  })
  if (context.budget.quitting) {
    return
  }
  const expectedStore = context.committed ? context.destination : context.currentStore
  const expectedId = context.committed ? context.profileId : context.outgoing.profile.id
  context.canResumeProfile =
    context.storeReady &&
    context.proxyReady &&
    (context.committed || context.currentStore.getProfilePersistenceDisposition() === 'writable') &&
    (context.committed || context.destinationSettled) &&
    captureProfileStore(state.store!) === expectedStore &&
    state.activeOrcaProfile?.profile.id === expectedId &&
    published?.activeProfileId === expectedId
  if (!context.canResumeProfile) {
    return
  }
  try {
    context.resumeConnector?.()
  } catch (error) {
    if (context.committed) {
      context.reportCompletionFailure(error)
    } else {
      context.canResumeProfile = false
      context.rollbackFailure = new Error('orca_profile_rollback_failed', { cause: error })
      console.error('[profile-swap] Failed to resume the outgoing connector:', error)
      return
    }
  }
  context.resumeProfileOperations?.()
  try {
    context.releaseWindows?.(context.committed)
  } catch (error) {
    if (context.committed) {
      context.reportCompletionFailure(error)
    } else {
      context.canResumeProfile = false
      context.rollbackFailure = new Error('orca_profile_rollback_failed', { cause: error })
      console.error('[profile-swap] Failed to release the outgoing windows:', error)
      return
    }
  }
  context.releaseRecoveredUi()
}

async function retireForTerminalQuit(context: ProfileSwitchContext): Promise<void> {
  if (!context.committed) {
    await Promise.all([restoreStore(context), retireDestination(context)])
    return
  }
  // B is the final-save owner; A's already-checkpointed maintenance must never be resumed.
  await context.currentStore.freezeWritesAsync().catch(context.reportCompletionFailure)
}

/** Invoked exactly once; its promise stays owned even after the bounded recovery response. */
export async function completeProfileSwitch(context: ProfileSwitchContext): Promise<void> {
  await context.budget.settle()
  if (context.budget.quitting) {
    await retireForTerminalQuit(context)
    return
  }
  let browser: Promise<void> = Promise.resolve()
  if (!context.committed) {
    browser = restoreBrowser(context)
    await Promise.all([restoreStore(context), retireDestination(context), restoreContext(context)])
  } else if (!context.browserReady) {
    requireProfileBrowserRestart()
  }
  await releaseConfirmedOwner(context)
  await browser
  if (context.budget.quitting) {
    await retireForTerminalQuit(context)
    return
  }
  if (
    context.canResumeProfile &&
    context.browserReady &&
    context.keepBrowserFence &&
    context.browserCutover &&
    !context.browserCutover.recreateOutgoingWindows
  ) {
    // This switch still owns exclusion and proved A/proxy; no retired guest needs a draft-discarding reload.
    context.keepBrowserFence = false
    clearProfileBrowserRestartAfterRecovery()
  }
  if (context.canResumeProfile && context.browserReady && !context.keepBrowserFence) {
    if (context.browserCutover) {
      context.browserCutover.resume()
    } else {
      context.browserOperations?.resume()
    }
    if (!context.committed && context.browserCutover?.recreateOutgoingWindows) {
      navigateRestoredProfileWindows()
    }
  }
  if (context.committed) {
    if (context.canResumeProfile) {
      navigateCommittedProfileWindows(context.warning)
    }
    retireOutgoingProfileStore(
      context.outgoing.profile.id,
      context.currentStore,
      context.reportCompletionFailure
    )
  }
}
