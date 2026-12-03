import type { Session } from 'electron'

const pending = new Set<Promise<unknown>>()
const owners = new Map<Session, string>()
const listeners = new Set<() => void>()
let activeProfileId: string | null = null
let paused = false

export function hasBrowserProfileOwner(): boolean {
  return activeProfileId !== null
}

export function browserProfileOwnerId(): string | null {
  return activeProfileId
}
export function browserProfileOperationsAllowed(): boolean {
  return !paused
}

export function browserProfileSessionAllowed(session: Session): boolean {
  return !paused && (!owners.has(session) || owners.get(session) === activeProfileId)
}

export function browserProfileOwnsSession(session: Session): boolean {
  return owners.has(session)
}

export function ownBrowserProfileSession(session: Session, profileId?: string): void {
  if (!profileId && owners.has(session)) {
    return
  }
  profileId ??= activeProfileId ?? undefined
  if (profileId && !owners.has(session)) {
    owners.set(session, profileId)
    notify()
  }
  if (profileId && owners.get(session) !== profileId) {
    throw new Error('browser_profile_session_owner_conflict')
  }
}

export function browserProfileSessions(profileId: string): Session[] {
  return [...owners].flatMap(([session, owner]) => (owner === profileId ? [session] : []))
}

export function publishBrowserProfileAdmission(profileId: string): void {
  activeProfileId = profileId
  notify()
}

export function onBrowserProfileAdmissionChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function trackBrowserProfileWork<T>(work: Promise<T>): Promise<T> {
  pending.add(work)
  void work.then(
    () => pending.delete(work),
    () => pending.delete(work)
  )
  return work
}

export function runBrowserProfileOperation<T>(operation: () => T): T {
  if (paused) {
    throw new Error('orca_browser_profile_switch_pending')
  }
  const result = operation()
  if (result instanceof Promise) {
    trackBrowserProfileWork(result)
  }
  return result
}

/** Streaming consumers must stop on cutover, not remain subscribed to the next profile's events. */
export function runBrowserProfileStream<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  callerSignal?: AbortSignal
): Promise<T> {
  return runBrowserProfileOperation(async () => {
    const cutover = new AbortController()
    const stop = onBrowserProfileAdmissionChanged(() => {
      if (paused) {
        cutover.abort(new Error('orca_browser_profile_switch_pending'))
      }
    })
    try {
      return await operation(
        callerSignal ? AbortSignal.any([callerSignal, cutover.signal]) : cutover.signal
      )
    } finally {
      stop()
    }
  })
}

export type BrowserProfileOperationBarrier = {
  drain: () => Promise<void>
  resume: () => void
}

export function pauseBrowserProfileOperations(): BrowserProfileOperationBarrier {
  if (paused) {
    throw new Error('orca_browser_profile_switch_pending')
  }
  paused = true
  notify()
  return {
    drain: async () => {
      while (pending.size > 0) {
        await Promise.allSettled(pending)
      }
    },
    resume: () => {
      paused = false
      notify()
    }
  }
}

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}
