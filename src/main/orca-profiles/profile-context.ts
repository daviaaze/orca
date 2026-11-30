import { randomUUID } from 'node:crypto'
import type { Store } from '../persistence/loading-store/store'

export type ProfileContext = {
  readonly profileId: string
  readonly generation: string
  readonly profileDirectory: string
  readonly store: Store
  readonly signal: AbortSignal
}

export function createProfileContext(
  profileId: string,
  store: Store,
  signal: AbortSignal = new AbortController().signal
): ProfileContext {
  const profileDirectory = store.getProfileStorageDirectory()
  return Object.freeze({ profileId, profileDirectory, store, signal, generation: randomUUID() })
}
