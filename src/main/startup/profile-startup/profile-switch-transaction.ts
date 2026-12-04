import type { OrcaProfileListState } from '../../../shared/orca-profiles/orca-profiles'
import type { SwapActiveProfileOptions } from './swap-active-profile'
import { prepareProfileSwitch } from './prepare-profile-switch'
import { prepareProfileNativeState } from './profile-native-state'
import { drainProfileWindows } from './profile-window-drain'
import { pauseMainProcessConnectorForProfileSwitch } from '../cloud-startup/main-process-connector-startup'
import { pauseProfileOperations } from '../../persistence/loading-store/profile-operation-admission'
import {
  hasBrowserProfileOwner,
  pauseBrowserProfileOperations
} from '../../browser/sessions/browser-profile-admission'
import { applyProfileSwitchProxy } from '../../browser/sessions/profile-switch-proxy'
import { setActiveOrcaProfile } from '../../orca-profiles/profile-index-store'
import { mainProcessState as state } from '../main-process-state'
import { swapStore } from '../../persistence/loading-store/store-swap'
import { requireProfileBrowserRestart } from './profile-switch-health'
import type { ProfileSwitchContext } from './profile-switch-context'

export async function executeProfileSwitch(
  context: ProfileSwitchContext,
  options: SwapActiveProfileOptions,
  list: OrcaProfileListState
): Promise<void> {
  const budget = context.budget
  const prepared = await prepareProfileSwitch(context.profileId, options, budget, list, (store) => {
    context.destination = store
    context.destinationSettled = false
  })
  if (!prepared) {
    context.alreadyActive = true
    return
  }
  const { incoming, destination } = prepared
  const applyNativeState = await budget.run(() =>
    prepareProfileNativeState(incoming, destination.store.getSettings(), context.userDataPath)
  )
  await drainProfileWindows(budget, (release) => {
    context.releaseWindows = release
  })
  await budget.run(
    () => pauseMainProcessConnectorForProfileSwitch(),
    (resume) => {
      context.resumeConnector = resume
    }
  )
  const operations = pauseProfileOperations()
  context.resumeProfileOperations = operations.resume
  budget.phase('browser')
  if (hasBrowserProfileOwner()) {
    context.browserReady = false
    context.proxyReady = false
    context.browserOperations = pauseBrowserProfileOperations()
    // Persistence-only startup must not instantiate Electron's browser singleton graph.
    const { BrowserProfileCutover } = await import('../../browser/sessions/browser-profile-cutover')
    budget.checkpoint()
    const browser = new BrowserProfileCutover(
      context.browserOperations,
      () => context.currentStore.getSettings(),
      state.core.runtime,
      operations.drained,
      () => budget.quitting
    )
    context.browserCutover = browser
    await budget.run((signal) =>
      browser.prepare(
        { orcaProfileId: context.profileId, profileDirectory: incoming.profileDirectory },
        destination.store.getSettings(),
        destination.store,
        signal,
        () => budget.closeUserCancelBeforeBrowserTeardown()
      )
    )
  } else {
    const applied = await budget.run(() =>
      applyProfileSwitchProxy(destination.store.getSettings(), () => {
        context.proxyChanged = true
        context.proxyReady = false
      })
    )
    if (!applied) {
      throw new Error('Browser profile preparation failed')
    }
  }
  await budget.run(() => operations.drained)
  await budget.run((signal) => context.currentStore.flushPendingOrThrowAsync({ signal }))
  await budget.run(
    (signal) => {
      context.storeReady = false
      return context.currentStore.beginProfileMaintenance({ signal })
    },
    (handle) => {
      context.maintenance = handle
    }
  )
  // Autonomous mutators may still finish after maintenance's final capture.
  if (context.currentStore.hasUnpersistedChanges()) {
    throw new Error('orca_profile_changed_during_cutover')
  }
  if (state.isQuitting) {
    throw new Error('orca_profile_switch_quitting')
  }
  budget.checkpoint()
  // No await separates the irreversible disk owner and all in-process ownership.
  const active = setActiveOrcaProfile(context.profileId, context.userDataPath)
  context.committed = true
  budget.commit()
  incoming.index.activeProfileId = active.activeProfileId
  incoming.index.profiles = active.profiles
  incoming.profile = active.profiles.find((profile) => profile.id === context.profileId)!
  state.activeOrcaProfile = incoming
  swapStore(destination.store)
  destination.store.restoreProfilePaneIdentity()
  context.storeReady = true
  context.proxyReady = true
  try {
    context.browserCutover?.publish()
    context.browserReady = true
  } catch (error) {
    requireProfileBrowserRestart()
    context.reportCompletionFailure(error)
  }
  applyNativeState()
}
