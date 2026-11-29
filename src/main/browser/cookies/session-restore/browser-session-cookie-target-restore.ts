import { session, type Session } from 'electron'
import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { cdpCookieScopeKey } from '../browser-cookie-clear-store'
import { groupByScope } from './browser-session-cookie-scopes'
import { readSessionCookieSnapshot } from './browser-session-cookie-snapshot-file'
import {
  pendingSnapshotRemoval,
  sessionCookieTrackers as trackers,
  type SessionCookieTracker
} from './browser-session-cookie-tracker'
import {
  restoreLeftoverCookies,
  restoreUnpartitionedCookies
} from './browser-session-cookie-unpartitioned-restore'

// Each CDP read or partitioned restore opens a hidden renderer; profiles are unbounded in number.
const helperTargetSlots = new PrioritySemaphore(2)
export type SnapshotTarget = { label: string; filePath: string; partition: string }

/** A restore holds a page's first load, so it takes precedence over background saves. */
export function acquireSessionCookieSaveTarget(): Promise<() => void> {
  return helperTargetSlots.acquire(1)
}

export async function restoreFreshSnapshotTargets(
  targets: readonly SnapshotTarget[],
  track: (filePath: string, target: Session) => SessionCookieTracker,
  scheduleSave: (tracker: SessionCookieTracker) => void
): Promise<void> {
  const restores = await Promise.all(
    targets.map(async (snapshotTarget) => {
      const target = session.fromPartition(snapshotTarget.partition)
      // Start tracking before the read so a restored tab's changes cannot be missed.
      const tracker = track(snapshotTarget.filePath, target)
      tracker.reading = true
      await pendingSnapshotRemoval(snapshotTarget.filePath)
      const snapshot = await readSessionCookieSnapshot(snapshotTarget.filePath)
      const saved = snapshot ?? []
      tracker.saved = groupByScope(saved, cdpCookieScopeKey)
      tracker.savedFile = snapshot === null ? 'unread' : 'same'
      if (snapshot === null) {
        tracker.changedScopes.clear()
        tracker.pendingOverwrite = null
        console.warn(
          '[browser-session-cookies] Could not read saved cookies for',
          snapshotTarget.label,
          '- keeping the file; a full cookie clear resets it'
        )
      }
      return { label: snapshotTarget.label, target, saved, tracker }
    })
  )
  const current = (tracker: SessionCookieTracker): boolean =>
    trackers.get(tracker.filePath) === tracker
  try {
    await Promise.all(
      restores
        .filter(({ saved, tracker }) => saved.length > 0 && current(tracker))
        .map(async ({ label, target, saved, tracker }) => {
          let leftovers = saved
          try {
            leftovers = await restoreUnpartitionedCookies(target, saved)
          } catch (error) {
            console.warn('[browser-session-cookies] Restore failed for', label, error)
          }
          if (leftovers.length === 0) {
            return
          }
          const release = await helperTargetSlots.acquire(0)
          try {
            const missing = current(tracker)
              ? await restoreLeftoverCookies(target, leftovers, label)
              : []
            for (const cookie of missing) {
              const key = cdpCookieScopeKey(cookie)
              if (key) {
                tracker.unrestored.set(key, [...(tracker.unrestored.get(key) ?? []), cookie])
              }
            }
          } finally {
            release()
          }
        })
    )
  } finally {
    // Only a filled jar may be compared with the snapshot it restored.
    for (const { tracker } of restores) {
      tracker.reading = false
      if (tracker.changedScopes.size > 0) {
        scheduleSave(tracker)
      }
    }
  }
}
