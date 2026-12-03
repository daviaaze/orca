import { beforeEach, expect, it, vi } from 'vitest'
import { session, webContents } from 'electron'
import { ownBrowserProfileSession } from './browser-profile-admission'
import { closeBrowserProfileGuests } from './browser-profile-guests'

const fixture = vi.hoisted(
  (): {
    protection: 'discardable' | 'protected' | 'unknown'
    held: boolean
    veto: boolean
    closeFails: boolean
    closeArguments: boolean[]
    reset: () => void
  } => ({
    protection: 'discardable',
    held: false,
    veto: false,
    closeFails: false,
    closeArguments: [],
    reset: () => {}
  })
)
const manager = vi.hoisted(() => ({ unregisterAll: vi.fn() }))
vi.mock('electron', async () => {
  // Hoisted native-host construction precedes this test's value imports.
  const { EventEmitter } = await import('node:events')
  const target = {}
  class Guest extends EventEmitter {
    id = 91
    session = target
    destroyed = false
    isDestroyed(): boolean {
      return this.destroyed
    }
    getType(): string {
      return 'window'
    }
    close(options: { waitForBeforeUnload: boolean }): void {
      fixture.closeArguments.push(options.waitForBeforeUnload)
      if (fixture.closeFails) {
        throw new Error('native teardown unconfirmed')
      }
      if (fixture.veto) {
        this.emit('will-prevent-unload')
      } else {
        this.destroyed = true
        this.emit('destroyed')
      }
    }
  }
  const guest = new Guest()
  fixture.reset = () => {
    guest.destroyed = false
    guest.removeAllListeners()
  }
  return {
    session: { fromPartition: () => target },
    webContents: { getAllWebContents: () => [guest], fromId: () => guest }
  }
})
vi.mock('../guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    assertProfileSwitchReady: () => {},
    getManagedBrowserGuestContext: () => ({ browserPageId: 'page-A' }),
    isGuestMemoryProtected: () => false,
    unregisterAll: manager.unregisterAll
  }
}))
vi.mock('../guest-lifecycle/prompts/browser-javascript-dialogs', () => ({
  getBrowserJavaScriptDialog: () => null
}))
vi.mock('../guest-lifecycle/manager/registration/browser-guest-discard-protection', () => ({
  readBrowserGuestDiscardAdmission: () => ({ protection: fixture.protection, reason: 'observer' })
}))
vi.mock('../guest-lifecycle/browser-page-memory', () => ({
  readBrowserMemoryPageDiscardProtection: () => ({
    protection: fixture.held ? 'protected' : 'discardable',
    reason: 'held'
  })
}))
vi.mock('../hidden-helper-window', () => ({ isHiddenHelperContents: () => false }))

beforeEach(() => {
  fixture.reset()
  fixture.protection = 'discardable'
  fixture.held = false
  fixture.veto = false
  fixture.closeFails = false
  fixture.closeArguments.length = 0
  manager.unregisterAll.mockClear()
  ownBrowserProfileSession(session.fromPartition('persist:guest-A'), 'guest-A')
})

it.each(['protected', 'unknown'] as const)(
  'refuses %s live state before native destruction',
  async (protection) => {
    fixture.protection = protection
    await expect(closeBrowserProfileGuests('guest-A', null)).rejects.toThrow(
      'orca_browser_profile_switch_protected_state'
    )
    expect(webContents.fromId(91)!.isDestroyed()).toBe(false)
    expect(fixture.closeArguments).toEqual([])
  }
)

it('keeps a held agent page alive even when its form observer reports clean', async () => {
  fixture.held = true
  await expect(closeBrowserProfileGuests('guest-A', null)).rejects.toThrow(
    'orca_browser_profile_switch_protected_state'
  )
  expect(webContents.fromId(91)!.isDestroyed()).toBe(false)
})

it('honors a native beforeunload refusal without declaring its guest retired', async () => {
  fixture.veto = true
  await expect(closeBrowserProfileGuests('guest-A', null)).rejects.toThrow(
    'Browser guest retirement unconfirmed'
  )
  expect(fixture.closeArguments).toEqual([true])
  expect(webContents.fromId(91)!.isDestroyed()).toBe(false)
  expect(manager.unregisterAll).not.toHaveBeenCalled()
})

it('does not retire bookkeeping after a native close throws', async () => {
  fixture.closeFails = true
  await expect(closeBrowserProfileGuests('guest-A', null)).rejects.toThrow(
    'Browser guest retirement unconfirmed'
  )
  expect(webContents.fromId(91)!.isDestroyed()).toBe(false)
  expect(manager.unregisterAll).not.toHaveBeenCalled()
})

it('confirms a clean native guest is gone before retiring its restorable registration', async () => {
  await closeBrowserProfileGuests('guest-A', null)
  expect(webContents.fromId(91)!.isDestroyed()).toBe(true)
  expect(manager.unregisterAll).toHaveBeenCalledWith('guest-destroyed')
})
