import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { OrcaProfileRefusal } from '../../../../../shared/orca-profiles/profile-action-result'

export type OrcaProfileFailureState = {
  orcaProfileFailure: OrcaProfileRefusal | null
  orcaProfileFailureOperation: 'create' | 'rename' | 'delete' | 'switch' | 'transfer' | null
  orcaProfileFailureRequestId: string | null
  orcaProfileRetryTargetId: string | null
  orcaProfileBrowserPaused: boolean
  /** Incremented only by authoritative push events, not list/action snapshots. */
  orcaProfileBrowserPauseRevision: number
}
export type OrcaProfileFailureScope = {
  requestId: string
  current(): boolean
  publish(failure: OrcaProfileRefusal): void
}

export function reconcileOrcaProfileBrowserFailure(
  failure: OrcaProfileRefusal | null,
  paused: boolean
): OrcaProfileRefusal | null {
  if (!failure) {
    return null
  }
  if (
    !paused &&
    (failure.code === 'orca_browser_profile_rollback_failed_restart_required' ||
      (failure.code === 'orca_browser_profile_switch_pending' && failure.browserPaused))
  ) {
    return null
  }
  if (failure.browserPaused === paused) {
    return failure
  }
  return { ...failure, browserPaused: paused }
}

export function beginOrcaProfileFailureScope(
  set: (update: Partial<OrcaProfileFailureState>) => void,
  get: () => OrcaProfileFailureState,
  operation: OrcaProfileFailureState['orcaProfileFailureOperation'],
  targetId: string | null = null
): OrcaProfileFailureScope {
  const requestId = createNonSecureContextUuid()
  const browserPauseRevision = get().orcaProfileBrowserPauseRevision
  set({
    orcaProfileFailure: null,
    orcaProfileFailureOperation: operation,
    orcaProfileFailureRequestId: requestId,
    orcaProfileRetryTargetId: targetId
  })
  const current = (): boolean => get().orcaProfileFailureRequestId === requestId
  return {
    requestId,
    current,
    publish: (failure) => {
      const state = get()
      // A later admission event wins in both directions over this request's snapshot.
      const paused =
        state.orcaProfileBrowserPauseRevision === browserPauseRevision
          ? state.orcaProfileBrowserPaused || failure.browserPaused === true
          : state.orcaProfileBrowserPaused
      if (paused !== state.orcaProfileBrowserPaused) {
        set({ orcaProfileBrowserPaused: paused })
      }
      if (current()) {
        set({
          orcaProfileFailure:
            failure.code === 'orca_profile_switch_canceled'
              ? null
              : reconcileOrcaProfileBrowserFailure(failure, paused)
        })
      }
    }
  }
}
