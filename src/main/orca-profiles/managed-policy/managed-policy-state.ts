import type {
  OrcaManagedPolicy,
  OrcaManagedPolicyLoadState
} from '../../../shared/orca-profiles/orca-managed-policy'
import { loadManagedPolicy } from './managed-policy-reader'
import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'

let currentState: OrcaManagedPolicyLoadState = { status: 'none' }
let initialized = false

export async function initializeManagedPolicy(
  options?: Parameters<typeof loadManagedPolicy>[0]
): Promise<OrcaManagedPolicyLoadState> {
  currentState = await loadManagedPolicy(options)
  initialized = true
  if (currentState.status === 'invalid') {
    console.warn(
      `[orca-managed-policy] Managed policy from ${currentState.source} is invalid; failing closed: ${currentState.error}`
    )
  }
  return currentState
}

export function getManagedPolicyState(): OrcaManagedPolicyLoadState {
  return currentState
}

export function getActiveManagedPolicy(): OrcaManagedPolicy | undefined {
  return currentState.status === 'active' ? currentState.policy : undefined
}

/** True whenever an OS managed policy is present (active OR malformed/fail-closed). */
export function isDeviceManaged(): boolean {
  return currentState.status !== 'none'
}

/**
 * True only when the policy forces sign-in: an active requireSignIn policy, or any
 * malformed policy (fail closed). A telemetry-only policy keeps local profiles usable.
 */
export function isSignInRequiredByManagedPolicy(): boolean {
  return (
    currentState.status === 'invalid' ||
    (currentState.status === 'active' && currentState.policy.requireSignIn)
  )
}

/** Ordinary managed startup may hold a local profile at sign-in; explicit selections may not. */
export function assertManagedProfileSelection(profile: OrcaProfileSummary | undefined): void {
  if (
    isSignInRequiredByManagedPolicy() &&
    (!profile || profile.kind === 'local' || !profile.cloud)
  ) {
    throw new Error('local_profile_disabled_by_managed_policy')
  }
}

export function isManagedPolicyInitialized(): boolean {
  return initialized
}

export function setManagedPolicyStateForTests(state: OrcaManagedPolicyLoadState): void {
  currentState = state
  initialized = true
}

export function resetManagedPolicyStateForTests(): void {
  currentState = { status: 'none' }
  initialized = false
}
