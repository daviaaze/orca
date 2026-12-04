import type { StoreRuntimeState } from '../store-runtime-state'
import { suspendGithubCachePersistence } from '../github-cache/github-cache-persistence'

export type ProfileQuitTransition = Exclude<StoreRuntimeState['profileQuitPhase'], 'none'>

/**
 * Requested stops routine dispatch, retaining this owner's right to settle for the terminal checkpoint.
 * Sealed follows the exclusive join: no later maintenance readmission, but its explicit final save remains.
 * Abandonment is irreversible and cannot release a late writer into either ordinary or terminal saving.
 */
export function transitionProfileStateQuit(
  runtime: StoreRuntimeState,
  phase: ProfileQuitTransition
): void {
  if (runtime.profileQuitPhase === 'abandoned') {
    return
  }
  if (runtime.profileQuitPhase === 'none') {
    runtime.profileQuitPhase = 'requested'
    if (runtime.writeTimer) {
      clearTimeout(runtime.writeTimer)
      runtime.writeTimer = null
    }
    suspendGithubCachePersistence(runtime)
  }
  if (phase === 'requested') {
    return
  }
  runtime.profileQuitPhase = phase
  if (phase === 'abandoned') {
    runtime.writesFrozen = true
    runtime.quitFlushStarted = true
  }
}

export function maintenanceSealed(runtime: StoreRuntimeState): boolean {
  return (
    runtime.quitFlushStarted ||
    runtime.profileQuitPhase === 'sealed' ||
    runtime.profileQuitPhase === 'abandoned'
  )
}
