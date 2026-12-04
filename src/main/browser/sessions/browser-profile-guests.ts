import { webContents, type WebContents } from 'electron'
import type { AgentBrowserBridge } from '../agent-browser/agent-browser-bridge'
import { browserManager } from '../guest-lifecycle/manager/browser-manager'
import { getBrowserJavaScriptDialog } from '../guest-lifecycle/prompts/browser-javascript-dialogs'
import { readBrowserGuestDiscardAdmission } from '../guest-lifecycle/manager/registration/browser-guest-discard-protection'
import { readBrowserMemoryPageDiscardProtection } from '../guest-lifecycle/browser-page-memory'
import { isHiddenHelperContents } from '../hidden-helper-window'
import { browserProfileSessions } from './browser-profile-admission'

type GuestBridge = Pick<AgentBrowserBridge, 'isRoutedPage' | 'holdsPageNetworkState'> | null

function profileGuests(profileId: string): WebContents[] {
  const sessions = new Set(browserProfileSessions(profileId))
  return webContents
    .getAllWebContents()
    .filter(
      (contents) =>
        !contents.isDestroyed() &&
        contents.getType() !== 'backgroundPage' &&
        sessions.has(contents.session) &&
        !isHiddenHelperContents(contents)
    )
}

/** A profile checkpoint saves tab models, not arbitrary live forms, dialogs, POSTs or agent state. */
export function protectedBrowserProfileGuests(
  profileId: string,
  bridge: GuestBridge
): WebContents[] {
  return profileGuests(profileId).filter((contents) => {
    const pageId = browserManager.getManagedBrowserGuestContext(contents.id)?.browserPageId
    const protection = readBrowserGuestDiscardAdmission(contents, false)
    if (
      protection.protection !== 'discardable' ||
      getBrowserJavaScriptDialog(contents.id) !== null ||
      (pageId &&
        (readBrowserMemoryPageDiscardProtection(pageId, contents, undefined, true).protection !==
          'discardable' ||
          browserManager.isGuestMemoryProtected(pageId) ||
          bridge?.isRoutedPage(pageId) ||
          bridge?.holdsPageNetworkState(pageId)))
    ) {
      return true
    }
    return false
  })
}

export function assertBrowserProfileGuestsRestorable(profileId: string, bridge: GuestBridge): void {
  browserManager.assertProfileSwitchReady()
  const contents = protectedBrowserProfileGuests(profileId, bridge)[0]
  if (contents) {
    const protection = readBrowserGuestDiscardAdmission(contents, false)
    throw new Error(
      `orca_browser_profile_switch_protected_state: ${contents.id} (${protection.reason})`
    )
  }
}

/** Only confirmed closes retire ownership; a page veto is never overridden by a profile switch. */
export async function closeBrowserProfileGuests(
  profileId: string,
  bridge: GuestBridge
): Promise<void> {
  assertBrowserProfileGuestsRestorable(profileId, bridge)
  const results = await Promise.allSettled(
    profileGuests(profileId).map((contents) => {
      const { promise, resolve, reject } = Promise.withResolvers<void>()
      const clear = (): void => {
        contents.removeListener('destroyed', destroyed)
        contents.removeListener('will-prevent-unload', protectedState)
      }
      const destroyed = (): void => {
        clear()
        resolve()
      }
      const protectedState = (): void => {
        clear()
        reject(new Error('orca_browser_profile_switch_protected_state: beforeunload'))
      }
      contents.once('destroyed', destroyed)
      contents.once('will-prevent-unload', protectedState)
      try {
        contents.close({ waitForBeforeUnload: true })
      } catch (error) {
        clear()
        reject(error)
      }
      return promise
    })
  )
  const failures = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : []
  )
  if (failures.length) {
    throw new AggregateError(failures, 'Browser guest retirement unconfirmed')
  }
  browserManager.unregisterAll('guest-destroyed')
}
