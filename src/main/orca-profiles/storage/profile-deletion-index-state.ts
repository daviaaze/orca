import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProfileDeletionIntent } from './profile-deletion-intent'
import { readProfileDeletionIntents } from './profile-deletion-intent'

// The store lock excludes other writers; durable intent publication/removal refreshes this snapshot.
const knownIntents = new Map<string, readonly ProfileDeletionIntent[]>()

export function cachedProfileDeletionIntents(
  userDataPath: string
): readonly ProfileDeletionIntent[] | undefined {
  return knownIntents.get(userDataPath)
}

export function rememberProfileDeletionIntents(
  userDataPath: string,
  intents: readonly ProfileDeletionIntent[]
): void {
  knownIntents.set(userDataPath, intents)
}

/** One async discovery before startup selection; synchronous recovery is admitted only for a journal. */
export async function initializeProfileDeletionIndexState(userDataPath: string): Promise<void> {
  if (knownIntents.has(userDataPath)) {
    return
  }
  let names: string[]
  try {
    names = await readdir(join(userDataPath, 'profile-deletion-intents'))
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
    names = []
  }
  if (!names.some((name) => name.endsWith('.json'))) {
    knownIntents.set(userDataPath, [])
    return
  }
  readProfileDeletionIntents(userDataPath)
}
