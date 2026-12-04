import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { OrcaProfileRefusal } from '../../../../../shared/orca-profiles/profile-action-result'

export type OrcaProfileFailureState = {
  orcaProfileFailure: OrcaProfileRefusal | null
  orcaProfileFailureOperation: 'create' | 'rename' | 'delete' | 'switch' | 'transfer' | null
  orcaProfileFailureRequestId: string | null
  orcaProfileRetryTargetId: string | null
  orcaProfileBrowserPaused: boolean
}
export type OrcaProfileFailureScope = {
  requestId: string
  current(): boolean
  publish(failure: OrcaProfileRefusal): void
}

export function beginOrcaProfileFailureScope(
  set: (update: Partial<OrcaProfileFailureState>) => void,
  get: () => OrcaProfileFailureState,
  operation: OrcaProfileFailureState['orcaProfileFailureOperation'],
  targetId: string | null = null
): OrcaProfileFailureScope {
  const requestId = createNonSecureContextUuid()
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
      // Process-wide restart state cannot be cleared by an older request's healthy snapshot.
      if (failure.browserPaused) {
        set({ orcaProfileBrowserPaused: true })
      }
      if (current()) {
        set({
          orcaProfileFailure: failure.code === 'orca_profile_switch_canceled' ? null : failure
        })
      }
    }
  }
}
