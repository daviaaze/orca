import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ExtensionPageStart from '../extensions/profile-sessions/browser-extension-page-start'

const mocks = vi.hoisted(() => {
  const state: { extensionsReady: Promise<void> | null } = { extensionsReady: null }
  return Object.assign(state, {
    windows: new Array<MockBrowserWindow>(),
    BrowserWindow: vi.fn(),
    finishLoads: true,
    failLoads: false,
    loadedUrls: new Array<string>()
  })
})

class MockDebugger extends EventEmitter {
  attached = false

  isAttached(): boolean {
    return this.attached
  }

  detach(): void {
    this.attached = false
    this.emit('detach', {}, 'target closed')
  }
}

class MockWebContents extends EventEmitter {
  readonly id: number
  readonly debugger = new MockDebugger()
  url = ''
  title = ''
  destroyed = false
  readonly navigationHistory = {
    getAllEntries: () => (this.url ? [{ url: this.url, title: this.title }] : []),
    getActiveIndex: () => 0,
    length: () => (this.url ? 1 : 0),
    restore: vi.fn(
      async ({ entries, index = 0 }: { entries: Electron.NavigationEntry[]; index?: number }) => {
        this.url = entries[index].url
      }
    )
  }

  constructor(id: number) {
    super()
    this.id = id
  }

  getURL(): string {
    return this.url
  }

  getTitle(): string {
    return this.title
  }

  stopPainting(): void {}
  setFrameRate(): void {}
  isDestroyed(): boolean {
    return this.destroyed
  }

  loadURL(url: string): Promise<void> {
    mocks.loadedUrls.push(url)
    if (mocks.failLoads) {
      queueMicrotask(() => this.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', url, true))
    } else if (mocks.finishLoads) {
      queueMicrotask(() => this.emit('did-finish-load'))
      this.url = url
    }
    return Promise.resolve()
  }
}

class MockBrowserWindow {
  readonly webContents: MockWebContents
  private destroyed = false

  constructor() {
    this.webContents = new MockWebContents(mocks.windows.length + 1)
    mocks.windows.push(this)
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  destroy(): void {
    this.destroyed = true
    this.webContents.destroyed = true
    this.webContents.emit('destroyed')
  }
}

vi.mock('electron', () => ({ BrowserWindow: mocks.BrowserWindow }))
vi.mock('../sessions/profiles/browser-session-registry', () => ({
  browserSessionRegistry: {
    getDefaultProfile: vi.fn(() => ({ id: 'default', partition: 'persist:orca-browser' })),
    getProfile: vi.fn((id: string) => ({ id, partition: `persist:orca-browser-${id}` })),
    attachExtensions: vi.fn()
  }
}))
vi.mock('../extensions/profile-sessions/browser-extension-page-start', async (importActual) => ({
  ...(await importActual<typeof ExtensionPageStart>()),
  whenBrowserExtensionsStartFor: () => mocks.extensionsReady
}))

vi.mock('../guest-lifecycle/manager/registration/browser-guest-discard-protection', () => ({
  readBrowserGuestDiscardAdmission: (contents: { id: number }) => ({
    webContentsId: contents.id,
    protection: 'discardable',
    reason: 'clean'
  })
}))
import { OffscreenBrowserBackend } from './offscreen-browser-backend'
import type { OffscreenBrowserManager } from './offscreen-page-profile-state'
import { publishBrowserProfileAdmission } from '../sessions/browser-profile-admission'

function createManager(overrides: Partial<OffscreenBrowserManager> = {}): OffscreenBrowserManager {
  return {
    registerOffscreenGuest: () => true,
    unregisterGuest: vi.fn(),
    getWorktreeIdForTab: () => 'wt',
    closePopupPage: async () => false,
    getSessionProfileIdForTab: () => 'default',
    isAgentUsingPage: () => false,
    getPopupPages: () => [],
    ...overrides
  }
}

describe('OffscreenBrowserBackend lifecycle', () => {
  beforeEach(() => {
    mocks.windows.length = 0
    mocks.finishLoads = true
    mocks.failLoads = false
    mocks.loadedUrls.length = 0
    mocks.extensionsReady = null
    mocks.BrowserWindow.mockImplementation(function BrowserWindowMock(this: {
      webContents: MockWebContents
      isDestroyed: () => boolean
      destroy: () => void
    }) {
      const window = new MockBrowserWindow()
      this.webContents = window.webContents
      this.isDestroyed = window.isDestroyed.bind(window)
      this.destroy = window.destroy.bind(window)
    })
  })

  it('publishes safe page metadata while the offscreen guest retains its native URL', async () => {
    const onPageNavigated = vi.fn()
    const backend = new OffscreenBrowserBackend(createManager(), { onPageNavigated })
    await backend.createTab({ browserPageId: 'private-page', url: 'about:blank', worktreeId: 'wt' })
    const guest = mocks.windows[0].webContents
    guest.url = 'https://kagi.com/search?token=offscreen-secret&q=one'
    guest.title = guest.url
    guest.emit('did-stop-loading')
    expect(onPageNavigated).toHaveBeenLastCalledWith({
      worktreeId: 'wt',
      pageId: 'private-page',
      url: 'https://kagi.com/search?q=one',
      title: 'https://kagi.com/search?q=one'
    })
    expect(guest.getURL()).toBe('https://kagi.com/search?token=offscreen-secret&q=one')
    await backend.destroyAll()
  })

  it('keeps the submitted address only until the first load settles', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let startExtensions = (): void => {}
    mocks.extensionsReady = new Promise<void>((resolve) => (startExtensions = resolve))
    const backend = new OffscreenBrowserBackend(createManager())
    const privateUrl = 'https://kagi.com/search?token=offscreen-secret&q=one'
    await backend.createTab({ browserPageId: 'private-page', url: privateUrl, worktreeId: 'wt' })

    // Switched while extensions still hold the first load: the new page opens the same address.
    await backend.setTabProfile('private-page', 'work')
    mocks.failLoads = true
    startExtensions()
    await vi.waitFor(() => expect(mocks.loadedUrls).toEqual([privateUrl]))

    // That load failed with no committed URL; once it settles, a later switch must not resend the bearer.
    await new Promise((resolve) => setTimeout(resolve, 0))
    mocks.loadedUrls.length = 0
    await backend.setTabProfile('private-page', 'default')
    await vi.waitFor(() => expect(mocks.loadedUrls).toEqual(['https://kagi.com/search?q=one']))
    await backend.destroyAll()
    warn.mockRestore()
  })

  it('refuses an unsaved offscreen page before destroying its usable guest', async () => {
    const backend = new OffscreenBrowserBackend(createManager(), { isPageSaved: () => false })
    await backend.createTab({
      browserPageId: 'draft',
      url: 'https://example.com/draft',
      worktreeId: 'wt'
    })
    await expect(backend.suspendForProfileSwitch()).rejects.toThrow(
      'orca_browser_profile_switch_protected_state'
    )
    expect(backend.ownsTab('draft')).toBe(true)
    expect(mocks.windows[0].webContents.getURL()).toBe('https://example.com/draft')
    await backend.destroyAll()
  })

  it('preserves saved A history across rollback without giving it to a same-id B page', async () => {
    const manager = createManager()
    const backend = new OffscreenBrowserBackend(manager, { isPageSaved: () => true })
    const create = (url: string) =>
      backend.createTab({ browserPageId: 'same-page', url, worktreeId: 'wt' })
    publishBrowserProfileAdmission('history-A')
    await create('https://a.example.com/form')
    await backend.suspendForProfileSwitch()
    expect(manager.unregisterGuest).toHaveBeenCalledWith('same-page', 'guest-destroyed')
    publishBrowserProfileAdmission('history-B')
    await create('https://b.example.com/')
    expect(mocks.windows[1].webContents.navigationHistory.restore).not.toHaveBeenCalled()
    expect(mocks.windows[1].webContents.getURL()).toBe('https://b.example.com/')
    await backend.suspendForProfileSwitch()
    publishBrowserProfileAdmission('history-A')
    await create('https://a.example.com/fallback')
    expect(mocks.windows[2].webContents.getURL()).toBe('https://a.example.com/form')
    await backend.destroyAll()
  })

  it('never certifies a failed owner retirement merely because its native guest is gone', async () => {
    const backend = new OffscreenBrowserBackend(createManager(), {
      isPageSaved: () => true,
      getAgentBrowserBridge: () => ({
        onPageClosed: async () => {
          throw new Error('agent cleanup unconfirmed')
        },
        onProcessSwap: async () => {},
        isRoutedPage: () => false,
        holdsPageNetworkState: () => false
      })
    })
    await backend.createTab({
      browserPageId: 'held',
      url: 'https://example.com/',
      worktreeId: 'wt'
    })
    await expect(backend.suspendForProfileSwitch()).rejects.toThrow(
      'Offscreen browser profile drain failed'
    )
    expect(backend.ownsTab('held')).toBe(false)
    await expect(backend.suspendForProfileSwitch()).rejects.toThrow(
      'Offscreen browser profile drain failed'
    )
    await backend.destroyAll()
  })
})
