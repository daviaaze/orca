import { AsyncLocalStorage } from 'node:async_hooks'

export type ProfileStoreRecoveryOwner = {
  readonly profileId: string
}

// Serializes every operation that moves profile data between stores (a profile
// switch, a cross-profile project transfer). Without it a transfer can read the
// target's active state, then a switch can commit the index mid-transfer, and
// the two write to different profiles' databases.
let exclusiveChain: Promise<void> = Promise.resolve()
let relaunchSeals: Set<symbol> | undefined
let recoveryOwners: Map<symbol, ProfileStoreRecoveryOwner> | undefined
let quitSealed = false
const profileStoreOperation = new AsyncLocalStorage<boolean>()

export function sealProfileStoreOperationsForRelaunch(): () => void {
  const seal = Symbol('profile-relaunch')
  ;(relaunchSeals ??= new Set()).add(seal)
  return () => {
    relaunchSeals?.delete(seal)
  }
}

/** Retains the recovery owner as well as its seal; only its own settled cleanup may release it. */
export function holdProfileStoreRecovery(owner: ProfileStoreRecoveryOwner): () => void {
  const seal = Symbol('profile-recovery')
  ;(recoveryOwners ??= new Map()).set(seal, owner)
  return () => {
    recoveryOwners?.delete(seal)
  }
}
/** will-quit is past renderer vetoes; let rollback release maintenance before final store close. */
export async function settleProfileStoreOperationsBeforeQuit(): Promise<void> {
  quitSealed = true
  await exclusiveChain
}

export function runExclusiveProfileStoreOperation<T>(operation: () => Promise<T>): Promise<T> {
  if (profileStoreOperation.getStore()) {
    return Promise.reject(new Error('orca_profile_store_operation_reentered'))
  }
  if (quitSealed || relaunchSeals?.size || recoveryOwners?.size) {
    return Promise.reject(new Error('orca_profile_relaunch_pending'))
  }
  const run = exclusiveChain.then(() => {
    if (quitSealed || relaunchSeals?.size || recoveryOwners?.size) {
      throw new Error('orca_profile_relaunch_pending')
    }
    return profileStoreOperation.run(true, operation)
  })
  // Keep the chain alive even if this operation fails, so the next queued call still runs.
  exclusiveChain = run.then(
    () => undefined,
    () => undefined
  )
  return run
}
