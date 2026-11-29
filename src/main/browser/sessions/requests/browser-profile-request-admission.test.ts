import { session } from 'electron'
import { expect, it, vi } from 'vitest'
import { openHiddenHelperWindow } from '../../hidden-helper-window'
import {
  ownBrowserProfileSession,
  pauseBrowserProfileOperations,
  publishBrowserProfileAdmission
} from '../browser-profile-admission'
import {
  installBrowserSessionRequestGate,
  removeBrowserSessionRequestGate
} from './browser-session-request-gate'

type Listener = (
  details: Electron.OnBeforeRequestListenerDetails,
  answer: (response: Electron.CallbackResponse) => void
) => void
const fixture = vi.hoisted(
  (): {
    contents: Map<number, object>
    nextId: number
    listener: Listener | null
  } => ({ contents: new Map(), nextId: 1, listener: null })
)
vi.mock('electron', async () => {
  // Vitest runs this mock factory before static import bindings initialize.
  const { EventEmitter } = await import('node:events')
  return {
    session: {
      fromPartition: () => ({
        extensions: Object.assign(new EventEmitter(), { getAllExtensions: () => [] }),
        webRequest: {
          onBeforeRequest: (next: Listener | null) => {
            fixture.listener = next
          }
        }
      })
    },
    webContents: { fromId: (id: number) => fixture.contents.get(id) },
    BrowserWindow: class {
      webContents = { id: fixture.nextId++ }
      constructor() {
        fixture.contents.set(this.webContents.id, this.webContents)
      }
    }
  }
})
vi.mock('../../../network/proxy-settings', () => ({
  getProxySessionApplicationReadiness: () => true,
  isProxySessionApplicationReady: () => true
}))

it('allows only main-owned local helper documents while fencing every outgoing network request', async () => {
  const target = session.fromPartition('persist:request-gate-fixture')
  publishBrowserProfileAdmission('request-A')
  ownBrowserProfileSession(target, 'request-A')
  installBrowserSessionRequestGate(target)
  const barrier = pauseBrowserProfileOperations()
  const helper = openHiddenHelperWindow(target).webContents.id
  fixture.contents.set(999, { id: 999 })
  const request = async (
    url: string,
    webContentsId: number
  ): Promise<Electron.CallbackResponse> => {
    const { promise, resolve } = Promise.withResolvers<Electron.CallbackResponse>()
    fixture.listener!(
      {
        id: 1,
        url,
        webContentsId,
        method: 'GET',
        resourceType: 'mainFrame',
        referrer: '',
        timestamp: 0,
        uploadData: []
      },
      resolve
    )
    return promise
  }
  try {
    expect(await request('data:text/html,<title>cookie helper</title>', helper)).toEqual({})
    expect(await request('https://example.invalid/', helper)).toEqual({ cancel: true })
    expect(await request('data:text/html,<script>untrusted</script>', 999)).toEqual({
      cancel: true
    })
    removeBrowserSessionRequestGate(target)
    expect(await request('https://example.invalid/', 999)).toEqual({ cancel: true })
    publishBrowserProfileAdmission('request-B')
    barrier.resume()
    expect(await request('https://example.invalid/', helper)).toEqual({ cancel: true })
    expect(await request('data:text/html,<title>A snapshot</title>', helper)).toEqual({})
  } finally {
    publishBrowserProfileAdmission('request-A')
    barrier.resume()
    removeBrowserSessionRequestGate(target)
    fixture.contents.clear()
    vi.resetModules()
  }
})
