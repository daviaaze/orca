/**
 * Electron never writes session cookies (no expiry) to a partition's cookie database, so sites
 * that sign in with one sign out on every restart. Chrome keeps them when it restores the last
 * session, and Orca always restores its tabs, so Orca saves them itself and puts them back.
 */
import { session, type Session } from 'electron'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { CdpCookie } from '../browser-cdp-cookie'
import { cdpCookieScopeKey, openCookieClearStore } from '../browser-cookie-clear-store'
import { withCookieMutationLock } from '../mutation/cookie-mutation-lock'
import {
  exactCookieIdentity,
  groupByScope,
  sameSavedCookies,
  savedCookiesAfterChanges,
  withoutObservedUnrestored,
  withUnrestoredCookies,
  type ScopeChange
} from './browser-session-cookie-scopes'
import { canSealSessionCookies, snapshotPath } from './browser-session-cookie-snapshot-file'
import {
  acquireSessionCookieSaveTarget,
  restoreFreshSnapshotTargets,
  type SnapshotTarget
} from './browser-session-cookie-target-restore'
import {
  cancelPendingSave,
  commitPendingOverwrite,
  createSessionCookieTracker,
  pendingSnapshotRemovals,
  queueSnapshotWrite,
  sessionCookieTrackers as trackers,
  writeTrackedSnapshot,
  type SessionCookieTracker
} from './browser-session-cookie-tracker'

// Chromium commits its own cookie store this often.
const SAVE_DELAY_MS = 30_000
// Finite autonomous retry budget when capture (CDP read or write) keeps failing without new events.
const MAX_CAPTURE_RETRIES = 2

let quitting = false

type SessionCookieRead = { cookies: CdpCookie[]; observedLive?: CdpCookie[] }
/** Puts back each profile's saved session cookies; tracking starts first so no change is missed. */
export async function restoreBrowserSessionCookies(
  profiles: readonly BrowserSessionProfile[],
  profileDirectory?: string
): Promise<void> {
  const targets = profiles.map((profile) => ({
    label: profile.id,
    filePath: snapshotPath(profile.id, profileDirectory),
    partition: profile.partition
  }))
  const restore = restoreSnapshotTargets(targets)
  const restored = restore.catch(() => {})
  for (const { filePath } of targets) {
    const tracker = trackers.get(filePath)
    if (tracker) {
      tracker.restored = restored
    }
  }
  await restore
}

export async function restoreSnapshotTargets(targets: readonly SnapshotTarget[]): Promise<void> {
  const existing = targets.flatMap(({ filePath }) => {
    const tracker = trackers.get(filePath)
    return tracker?.restored ? [tracker.restored] : []
  })
  const fresh = targets.filter(({ filePath }) => !trackers.has(filePath))
  const restoring = restoreFreshSnapshotTargets(fresh, track, scheduleSave)
  for (const { filePath } of fresh) {
    const tracker = trackers.get(filePath)
    if (tracker) {
      tracker.restored = restoring
    }
  }
  await Promise.all([...existing, restoring])
}

/** For a profile created after launch: nothing to restore yet. */
export function trackBrowserSessionCookies(profile: BrowserSessionProfile): void {
  track(snapshotPath(profile.id), session.fromPartition(profile.partition))
}

function track(filePath: string, target: Session): SessionCookieTracker {
  return createSessionCookieTracker(filePath, target, () => quitting, scheduleSave)
}

export function scheduleSave(tracker: SessionCookieTracker): void {
  // An unread file is left as it is, so nothing would be saved over it; quit takes the last write.
  const fenced = quitting || tracker.reading || tracker.savedFile === 'unread'
  if (!tracker.timer && !tracker.changedDuringSave && !fenced) {
    tracker.timer = setTimeout(
      () => void queueSnapshotWrite(tracker, () => saveSessionCookies(tracker)),
      SAVE_DELAY_MS
    )
  }
}

async function saveSessionCookies(tracker: SessionCookieTracker, strict = false): Promise<void> {
  tracker.timer = null
  if (tracker.savedFile === 'unread') {
    return
  }
  // Background saves get one retry; a strict ownership barrier must independently repair stale disk data.
  const rewrite = tracker.savedFile === 'stale' && (strict || !tracker.rewriteRetried)
  tracker.rewriteRetried ||= rewrite
  // A failed clear that kept nothing removes the file first: neither sealing nor a read of the
  // jar (which may fail) can hold that up. Capturing newer cookies is a separate step.
  const current = !quitting && trackers.get(tracker.filePath) === tracker
  let forced = rewrite
  if (rewrite && tracker.saved.size === 0 && current) {
    // This is its one removal attempt. If it fails, a newer cookie read below may still replace
    // the file (a sealed write replaces it whole); an empty read leaves it to quit.
    forced = false
    try {
      await writeTrackedSnapshot(tracker, [])
    } catch (error) {
      if (strict) {
        throw error
      }
      console.warn('[browser-session-cookies] Save failed:', error)
    }
  }
  // Quit or a retirement may have started during that removal: neither may wait on the lock below.
  if (quitting || trackers.get(tracker.filePath) !== tracker) {
    return
  }
  if (!canSealSessionCookies()) {
    if (strict) {
      throw new Error('browser_session_cookies_unsealable')
    }
    return
  }
  const changedDuringSave = new Map<string, ScopeChange>()
  tracker.changedDuringSave = changedDuringSave
  let failure: unknown
  try {
    const read = await readSessionCookies(tracker)
    if (!read && strict) {
      throw new Error('browser_session_cookie_flush_unavailable')
    }
    // After quit or deletion the file belongs to the quit prune or is gone.
    if (read && !quitting && trackers.get(tracker.filePath) === tracker) {
      const nextUnrestored = read.observedLive
        ? withoutObservedUnrestored(tracker.unrestored, read.observedLive)
        : tracker.unrestored
      const cookies = withUnrestoredCookies(read.cookies, nextUnrestored)
      const saved = groupByScope(cookies, cdpCookieScopeKey)
      // Sites often re-set a session cookie to the value it already had; skip the sealed write.
      if ((forced && tracker.savedFile === 'stale') || !sameSavedCookies(tracker.saved, saved)) {
        await writeTrackedSnapshot(tracker, cookies)
      }
      // Only after the write: a save that fails or is fenced off must not forget them.
      // Overwrites seen before the read settled stay here too (fail-closed if quit runs next).
      tracker.unrestored = nextUnrestored
      tracker.fullRead = false
      tracker.captureFailures = 0
      tracker.changedScopes = changedDuringSave
    }
  } catch (error) {
    tracker.captureFailures += 1
    if (strict) {
      failure = error
    } else {
      console.warn('[browser-session-cookies] Save failed:', error)
    }
  } finally {
    tracker.changedDuringSave = null
  }
  if (failure) {
    throw failure
  }
  // A deleted profile's or a quitting app's leftover changes must not reopen a CDP target every 30 s.
  if (quitting || trackers.get(tracker.filePath) !== tracker) {
    return
  }
  // A change seen during this save gets its own. A capture that failed retries a few times; a
  // rewrite that failed again waits for a newer change or quit.
  if (changedDuringSave.size > 0) {
    tracker.captureFailures = 0
    scheduleSave(tracker)
    return
  }
  const needsRetry =
    tracker.fullRead || (tracker.savedFile !== 'stale' && tracker.changedScopes.size > 0)
  if (needsRetry && tracker.captureFailures <= MAX_CAPTURE_RETRIES) {
    scheduleSave(tracker)
  }
}

/** Sites that rotate a session cookie's value need no CDP read; anything else does, a few at a time. */
async function readSessionCookies(
  tracker: SessionCookieTracker
): Promise<SessionCookieRead | null> {
  const updated = await withCookieMutationLock(tracker.target, async () =>
    // Quit or a retirement may have started meanwhile (a failed removal, the lock): its write
    // must not queue behind this read.
    quitting || trackers.get(tracker.filePath) !== tracker
      ? null
      : savedCookiesAfterChanges(
          tracker.saved,
          tracker.changedScopes,
          await tracker.target.cookies.get({}),
          { unrestored: tracker.unrestored }
        )
  )
  // After a clear of a file this launch couldn't read, changes went unrecorded: read it all.
  if (!updated || (updated.certain && !tracker.fullRead)) {
    return updated ? { cookies: updated.cookies } : null
  }
  // Why the slot before the lock: a queued save must not hold its profile's imports and clears.
  const release = await acquireSessionCookieSaveTarget()
  try {
    return await withCookieMutationLock(tracker.target, async () => {
      // A save still queued behind an import when quit starts must not open a CDP target.
      if (quitting || trackers.get(tracker.filePath) !== tracker) {
        return null
      }
      const store = openCookieClearStore(tracker.target)
      try {
        const live = await store.readAllCdpCookies()
        // Why only those with an exact identity: no restore can write the others back.
        const cookies = live.filter(
          (cookie) => cookie.session === true && exactCookieIdentity(cookie) !== null
        )
        return { cookies, observedLive: live }
      } finally {
        store.dispose()
      }
    })
  } finally {
    release()
  }
}

async function flushTrackerOnQuit(tracker: SessionCookieTracker): Promise<void> {
  commitPendingOverwrite(tracker)
  // A file still being read, or that could not be read, is left as it is: this keeps only
  // saved scopes, so it would replace that file with nothing. A failed clear gets a last try.
  const unchanged = tracker.changedScopes.size === 0 && tracker.savedFile === 'same'
  if (unchanged || tracker.reading || tracker.savedFile === 'unread') {
    tracker.quitFlushed = true
    return
  }
  // Nothing saved means nothing to keep: a failed clear's removal needs no live read.
  const live = tracker.saved.size === 0 ? [] : await tracker.target.cookies.get({})
  // Include any in-flight overwrite observed before the live read settled, then stop recording.
  commitPendingOverwrite(tracker)
  tracker.quitFlushed = true
  const projected = savedCookiesAfterChanges(tracker.saved, tracker.changedScopes, live, {
    preserveUncertain: true,
    unrestored: tracker.unrestored
  }).cookies
  const cookies = withUnrestoredCookies(projected, tracker.unrestored, {
    liveAll: live,
    saved: tracker.saved
  })
  // Checked after the read: a jar retired meanwhile has its file gone or going.
  const current = trackers.get(tracker.filePath) === tracker
  if (current && (cookies.length === 0 || canSealSessionCookies())) {
    // Tracked, so a clear queued after quit edits what quit wrote, not what it replaced.
    await writeTrackedSnapshot(tracker, cookies)
  }
}

/** Reusable flush: trackers retain their exact A session/file, so even later worker changes stay in A. */
export async function flushBrowserSessionCookiesForProfileSwitch(): Promise<void> {
  await Promise.all(pendingSnapshotRemovals())
  await Promise.all(
    [...trackers.values()].map(async (tracker) => {
      await tracker.restored
      cancelPendingSave(tracker)
      await queueSnapshotWrite(tracker, async () => {
        if (tracker.savedFile === 'unread' || trackers.get(tracker.filePath) !== tracker) {
          return
        }
        commitPendingOverwrite(tracker)
        if (tracker.changedScopes.size === 0 && tracker.savedFile === 'same') {
          return
        }
        await saveSessionCookies(tracker, true)
      })
    })
  )
}

/**
 * Final save on quit, without a CDP target (not safe this late). Unchanged scopes keep what was
 * saved. A changed scope keeps its one cookie with the live value when only that cookie was set
 * again; other restored scopes that only saw session inserts/overwrites keep only saved rows whose
 * value and protections were never overwritten and still appear unambiguously live; anything else
 * is dropped, so sign-outs, rotations, and twin swaps stick. Each jar's write is queued at the
 * cutoff, so it lands after any clear or save already writing, and a retirement still removing
 * another jar's file holds none up.
 */
export async function flushBrowserSessionCookiesOnQuit(): Promise<void> {
  quitting = true
  const removals = pendingSnapshotRemovals()
  const flushes = [...trackers.values()].map((tracker) => {
    cancelPendingSave(tracker)
    return queueSnapshotWrite(tracker, () => flushTrackerOnQuit(tracker)).catch((error: unknown) =>
      console.warn('[browser-session-cookies] Final save failed:', error)
    )
  })
  await Promise.all([...removals, ...flushes])
}
