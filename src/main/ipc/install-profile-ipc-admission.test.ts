import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { expect, it, vi } from 'vitest'
import { pauseProfileOperations } from '../persistence/loading-store/profile-operation-admission'
import { installProfileIpcAdmission } from './install-profile-ipc-admission'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))

it('admits only transaction progress and exact-token cancellation during a profile freeze', async () => {
  const original = ipcMain.handle
  const handlers = new Map<string, Parameters<typeof ipcMain.handle>[1]>()
  const ordinary = vi.fn(() => 'unsafe')
  vi.mocked(original).mockImplementation((channel, listener) => {
    handlers.set(channel, listener)
  })
  installProfileIpcAdmission()
  ipcMain.handle('orcaProfiles:cancelSwitch', () => false)
  ipcMain.handle('orcaProfiles:switchProgress', () => ({
    phase: 'browser-retiring',
    canCancel: false
  }))
  ipcMain.handle('orcaProfiles:list', ordinary)
  const invoke = (channel: string): unknown => {
    const listener = handlers.get(channel)
    if (!listener) {
      throw new Error(`Missing registered handler: ${channel}`)
    }
    // These stubs ignore their event; the wrapper decides whether the channel reaches them.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: neither these handlers nor the admission wrapper inspect the event.
    return listener({} as IpcMainInvokeEvent)
  }
  const barrier = pauseProfileOperations()
  try {
    expect(await invoke('orcaProfiles:cancelSwitch')).toBe(false)
    expect(await invoke('orcaProfiles:switchProgress')).toEqual({
      phase: 'browser-retiring',
      canCancel: false
    })
    expect(() => invoke('orcaProfiles:list')).toThrow('orca_profile_switch_pending')
    expect(ordinary).not.toHaveBeenCalled()
  } finally {
    barrier.resume()
    ipcMain.handle = original
    vi.restoreAllMocks()
  }
})
