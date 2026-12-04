import { getProfileUIWindows } from './profile-ui-windows'
import { prepareRendererForUpdate } from '../../window/renderer-relays/native-unload-coordinator'
import { mainProcessState as state } from '../main-process-state'
import type { ProfileSwitchBudget } from './profile-switch-budget'

/** A full held checkpoint covers debounced changes as well as the window's in-flight session IPCs. */
export async function drainProfileWindows(
  budget?: ProfileSwitchBudget,
  capture?: (release: (committed?: boolean) => void) => void
): Promise<(committed?: boolean) => void> {
  if (state.isQuitting) {
    throw new Error('orca_profile_switch_quitting')
  }
  const releases: ((committed?: boolean) => void)[] = []
  const prepared = new Set<number>()
  const deadline = AbortSignal.timeout(30_000)
  let released = false
  const releaseAll = (committed = false): void => {
    if (released) {
      return
    }
    released = true
    for (const release of releases) {
      release(committed)
    }
  }
  const captureRelease = (release: ((committed?: boolean) => void) | null | undefined): void => {
    if (!release) {
      return
    }
    if (released) {
      release()
    } else {
      releases.push(release)
    }
  }
  capture?.(releaseAll)
  try {
    for (;;) {
      deadline.throwIfAborted()
      const windows = getProfileUIWindows().filter(
        (window) => !window.webContents.isDestroyed() && !prepared.has(window.webContents.id)
      )
      if (windows.length === 0) {
        break
      }
      // Each renderer joins its own durability receipt; a sibling's flush cannot stand in for it.
      for (const window of windows) {
        deadline.throwIfAborted()
        const prepare = (signal: AbortSignal) =>
          prepareRendererForUpdate(
            window.webContents,
            'profile-switch',
            AbortSignal.any([signal, deadline])
          )
        const release = await (budget ? budget.run(prepare, captureRelease) : prepare(deadline))
        if (release === null) {
          throw new Error('orca_profile_window_checkpoint_failed')
        }
        if (!budget) {
          captureRelease(release)
        }
        prepared.add(window.webContents.id)
        deadline.throwIfAborted()
      }
    }
  } catch (error) {
    if (!capture) {
      releaseAll()
    }
    throw error
  }
  return releaseAll
}
