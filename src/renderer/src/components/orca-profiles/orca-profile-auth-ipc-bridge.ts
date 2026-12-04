import { useAppStore } from '../../store'
import { toast } from 'sonner'
import { translate } from '../../i18n/i18n'
import type { OrcaProfileSwitchProgress } from '../../../../shared/orca-profiles/profile-action-result'
import { PROFILE_ARRIVAL_KEY } from './profile-switch-arrival'

const PROFILE_SWITCH_WARNING_KEY = 'orca-profile-switch-warning'

export function registerOrcaProfileAuthIpcBridge(unsubs: (() => void)[]): void {
  const api = window.api.orcaProfiles
  if (typeof api?.onAuthStatusChanged === 'function') {
    unsubs.push(
      api.onAuthStatusChanged(() => {
        void useAppStore.getState().fetchOrcaProfileAuthStatus()
      })
    )
  }
  if (typeof api?.onSignInProgressChanged === 'function') {
    // Why: a sign-in can already be in flight when this window loads; a later event or teardown wins.
    let ignoreSnapshot = false
    const unsubscribe = api.onSignInProgressChanged((progress) => {
      ignoreSnapshot = true
      useAppStore.setState({ orcaProfileSignInProgress: progress })
    })
    unsubs.push(() => {
      ignoreSnapshot = true
      unsubscribe()
    })
    void Promise.resolve()
      .then(() => api.signInProgress())
      .then((progress) => {
        if (!ignoreSnapshot) {
          useAppStore.setState({ orcaProfileSignInProgress: progress ?? null })
        }
      })
      .catch(() => {})
  }
}

export function registerOrcaProfileSwitchIpcBridge(unsubs: (() => void)[]): void {
  try {
    if (window.sessionStorage.getItem(PROFILE_SWITCH_WARNING_KEY) === '1') {
      window.sessionStorage.removeItem(PROFILE_SWITCH_WARNING_KEY)
      toast.warning(
        translate(
          'orcaProfiles.switcher.servicesWarning',
          'Profile switched. Restart Orca to finish applying profile settings.'
        )
      )
    }
  } catch (error) {
    console.warn('[profile-swap] Could not read the profile completion notice:', error)
  }
  const api = window.api.orcaProfiles
  if (typeof api?.onBrowserPausedChanged === 'function') {
    unsubs.push(
      api.onBrowserPausedChanged((paused) =>
        useAppStore.getState().setOrcaProfileBrowserPaused(paused)
      )
    )
  }
  if (typeof api?.onSwitchProgress === 'function') {
    const applyProgress = (progress: OrcaProfileSwitchProgress | null): void => {
      useAppStore.setState((state) => {
        const previous = state.orcaProfileProgress
        const foreignRequest =
          progress &&
          progress.requestId !== previous?.requestId &&
          progress.operationId !== state.orcaProfileFailureRequestId
        const restoredRecovery =
          !progress &&
          previous?.phase === 'recovery' &&
          previous.operationId === state.orcaProfileFailureRequestId &&
          state.orcaProfileFailure?.code === 'orca_profile_rollback_failed'
        return {
          orcaProfileProgress: progress,
          orcaProfileSwitching: progress ? true : previous ? false : state.orcaProfileSwitching,
          ...(foreignRequest || restoredRecovery
            ? {
                orcaProfileFailure: null,
                orcaProfileFailureOperation: null,
                orcaProfileFailureRequestId: null,
                orcaProfileRetryTargetId: null
              }
            : {})
        }
      })
      if (progress?.phase === 'opening') {
        window.sessionStorage.setItem(PROFILE_ARRIVAL_KEY, progress.name)
      }
    }
    let received = false
    unsubs.push(
      api.onSwitchProgress((progress) => {
        received = true
        applyProgress(progress)
      })
    )
    void api
      .switchProgress()
      .then((progress) => {
        if (!received) {
          applyProgress(progress)
        }
      })
      .catch((error: unknown) => console.warn('[profiles] Could not read switch progress:', error))
  }
  if (typeof api?.onProfileSwitched === 'function') {
    unsubs.push(
      api.onProfileSwitched((warning) => {
        try {
          if (warning) {
            window.sessionStorage.setItem(PROFILE_SWITCH_WARNING_KEY, '1')
          }
        } catch (error) {
          console.warn('[profile-swap] Could not retain the profile completion notice:', error)
        }
      })
    )
  }
}
