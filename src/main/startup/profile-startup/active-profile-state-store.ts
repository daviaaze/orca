import {
  createProfileStateStoreForStartup,
  type ProfileStateStartupAuthorityOptions
} from '../../persistence/profile-state/startup/profile-state-startup-authority'
import type { Store } from '../../persistence/loading-store/store'
import { captureProfileStore } from '../../persistence/loading-store/store-swap'
import { mainProcessState } from '../main-process-state'

/** Speculative and retired writers must not announce that the published profile stopped saving. */
export async function createActiveProfileStateStore(options: ProfileStateStartupAuthorityOptions) {
  let owner: Store | undefined
  const result = await createProfileStateStoreForStartup({
    ...options,
    onPersistenceFailure: (error) => {
      const active = mainProcessState.store
      if (owner && active && captureProfileStore(active) === owner) {
        options.onPersistenceFailure?.(error)
      }
    }
  })
  owner = result.store
  return result
}
