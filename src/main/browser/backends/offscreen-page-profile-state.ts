import type { BrowserWindow } from 'electron'
import { redactBrowserHistorySnapshot } from '../../../shared/browser/navigation/browser-history-redaction'
import { browserProfileOwnerId } from '../sessions/browser-profile-admission'
import type { FreedOffscreenPage } from './offscreen-page-load'
import type { BrowserManager } from '../guest-lifecycle/manager/browser-manager'
import type { AgentBrowserBridge } from '../agent-browser/agent-browser-bridge'
import type { ServeBrowserPageState } from '../../runtime/browser/headless/serve-browser-tab-layout'
import { mustKeepOffscreenPage } from './offscreen-page-idle-freeing'

export type OffscreenBrowserManager = Pick<
  BrowserManager,
  | 'registerOffscreenGuest'
  | 'unregisterGuest'
  | 'getWorktreeIdForTab'
  | 'closePopupPage'
  | 'getSessionProfileIdForTab'
  | 'isAgentUsingPage'
  | 'getPopupPages'
>
export type OffscreenBrowserBackendOptions = {
  getAgentBrowserBridge?: () => Pick<
    AgentBrowserBridge,
    'onPageClosed' | 'onProcessSwap' | 'isRoutedPage' | 'holdsPageNetworkState'
  > | null
  onPageNavigated?: (page: ServeBrowserPageState) => void
  /** Only pages whose tab is saved are freed, since their next use restores them from it. */
  isPageSaved?: (page: { browserPageId: string; worktreeId: string }) => boolean
  /** How long a page may go without a command, capture or viewer before it is freed; 0 keeps it. */
  idleFreeMs?: () => number
}

export function assertRestorableOffscreenPages(
  windows: ReadonlyMap<string, BrowserWindow>,
  browserManager: OffscreenBrowserManager,
  options: OffscreenBrowserBackendOptions
): void {
  for (const [pageId, window] of windows) {
    const worktreeId = browserManager.getWorktreeIdForTab(pageId)
    if (
      !worktreeId ||
      !options.isPageSaved?.({ browserPageId: pageId, worktreeId }) ||
      mustKeepOffscreenPage(pageId, window.webContents, {
        browserManager,
        bridge: options.getAgentBrowserBridge?.() ?? null
      })
    ) {
      throw new Error(`orca_browser_profile_switch_protected_state: offscreen page ${pageId}`)
    }
  }
}

/** A reusable backend must never hand A's discarded navigation history to a same-id page in B. */
export class OffscreenProfilePageHistory {
  private readonly owners = new Map<string | null, Map<string, FreedOffscreenPage>>()

  get(pageId: string): FreedOffscreenPage | undefined {
    return this.owners.get(browserProfileOwnerId())?.get(pageId)
  }

  delete(pageId: string): void {
    this.owners.get(browserProfileOwnerId())?.delete(pageId)
  }

  remember(pageId: string, window: BrowserWindow, worktreeId: string): void {
    const owner = browserProfileOwnerId()
    let pages = this.owners.get(owner)
    if (!pages) {
      pages = new Map()
      this.owners.set(owner, pages)
    }
    const history = window.webContents.navigationHistory
    pages.set(pageId, {
      worktreeId,
      entries: redactBrowserHistorySnapshot(history.getAllEntries()),
      index: history.getActiveIndex()
    })
  }

  *[Symbol.iterator](): IterableIterator<[string, FreedOffscreenPage]> {
    const pages = this.owners.get(browserProfileOwnerId())
    if (pages) {
      yield* pages
    }
  }

  clear(): void {
    this.owners.clear()
  }
}

// Detach before destroy: rejected CDP snapshots can call capturePage during teardown and crash Electron.
export function endDebuggerSessions(window: BrowserWindow): void {
  const debuggerSession = window.webContents.debugger
  if (!debuggerSession.isAttached()) {
    return
  }
  try {
    debuggerSession.detach()
  } catch {
    // Native destruction still follows; a detach failure cannot keep this renderer alive.
  }
}
