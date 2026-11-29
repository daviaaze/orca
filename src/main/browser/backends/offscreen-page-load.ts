import type { BrowserWindow } from 'electron'
import { redactKagiSessionToken } from '../../../shared/browser/navigation/browser-url'
import type { loadPageWhenReady } from '../extensions/profile-sessions/browser-extension-page-start'

const LOAD_TIMEOUT_MS = 30_000
const requestedUrlByWindow = new WeakMap<BrowserWindow, string>()

export type FreedOffscreenPage = {
  worktreeId: string
  entries: Electron.NavigationEntry[]
  index: number
}

export function rememberRequestedOffscreenPageUrl(win: BrowserWindow, url: string): void {
  requestedUrlByWindow.set(win, url)
}

export function getRequestedOffscreenPageUrl(win: BrowserWindow): string {
  return requestedUrlByWindow.get(win) ?? ''
}

export function beginOffscreenPageLoad(
  win: BrowserWindow,
  requestedUrl: string,
  freed: FreedOffscreenPage | undefined,
  extensionsReady: Promise<void> | null,
  loadWhenReady: typeof loadPageWhenReady
): void {
  const url = requestedUrl || 'about:blank'
  // A history restore may fail after filling the page; only an empty page needs the saved URL.
  const load = (): Promise<void> =>
    freed
      ? win.webContents.navigationHistory
          .restore({ entries: freed.entries, index: freed.index })
          .catch(() =>
            win.webContents.navigationHistory.length() > 0
              ? undefined
              : loadOffscreenPageUrl(win, url)
          )
      : loadOffscreenPageUrl(win, url)
  const loaded = extensionsReady ? loadWhenReady(win.webContents, extensionsReady, load) : load()
  void loaded
    .catch((error) => {
      console.warn(
        '[offscreen-browser] page load failed:',
        error instanceof Error ? error.message : String(error)
      )
    })
    .finally(() => {
      // Once the first load settles, retain no bearer token for the life of the window.
      requestedUrlByWindow.set(win, redactKagiSessionToken(requestedUrl))
    })
}

/** Resolves once the page settles; only a main-frame load failure rejects. */
export async function loadOffscreenPageUrl(win: BrowserWindow, url: string): Promise<void> {
  const wc = win.webContents
  await new Promise<void>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      // Missing did-finish-load must not make a slow or about:blank tab unusable.
      resolve()
    }, LOAD_TIMEOUT_MS)

    const onFinish = (): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve()
    }
    const onFail = (
      _e: unknown,
      errorCode: number,
      errorDescription: string,
      _validatedURL: string,
      isMainFrame: boolean
    ): void => {
      // Subframe load failures do not make the whole page unusable.
      if (!isMainFrame) {
        return
      }
      if (settled) {
        return
      }
      settled = true
      cleanup()
      // Redirects and SPA navigations can abort loads with ERR_ABORTED (-3).
      if (errorCode === -3) {
        resolve()
        return
      }
      reject(new Error(`${errorDescription} (${errorCode})`))
    }
    const onDestroyed = (): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve()
    }
    const cleanup = (): void => {
      clearTimeout(timer)
      wc.removeListener('did-finish-load', onFinish)
      wc.removeListener('did-fail-load', onFail)
      wc.removeListener('destroyed', onDestroyed)
    }

    wc.on('did-finish-load', onFinish)
    wc.on('did-fail-load', onFail)
    wc.once('destroyed', onDestroyed)
    void wc.loadURL(url).catch(() => {
      // loadURL rejects on aborted navigations; did-fail-load handles the rest.
    })
  })
}
