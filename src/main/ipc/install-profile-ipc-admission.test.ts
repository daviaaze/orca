import { EventEmitter } from 'node:events'
import { ipcMain } from 'electron'
import { expect, it, vi } from 'vitest'
import { pauseProfileOperations } from '../persistence/loading-store/profile-operation-admission'
import { installProfileIpcAdmission } from './install-profile-ipc-admission'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))

it('allows switch progress and cancellation but blocks ordinary profile invokes during a freeze', () => {
  const original = ipcMain.handle
  const handlers = new EventEmitter()
  const cancel = vi.fn()
  const progress = vi.fn()
  const ordinary = vi.fn()
  vi.mocked(original).mockImplementation((channel, listener) => {
    handlers.on(channel, listener)
  })
  installProfileIpcAdmission()
  ipcMain.handle('orcaProfiles:cancelSwitch', cancel)
  ipcMain.handle('orcaProfiles:switchProgress', progress)
  ipcMain.handle('orcaProfiles:list', ordinary)
  const barrier = pauseProfileOperations()
  try {
    handlers.emit('orcaProfiles:cancelSwitch')
    handlers.emit('orcaProfiles:switchProgress')
    expect(cancel).toHaveBeenCalledOnce()
    expect(progress).toHaveBeenCalledOnce()
    expect(() => handlers.emit('orcaProfiles:list')).toThrow('orca_profile_switch_pending')
    expect(ordinary).not.toHaveBeenCalled()
  } finally {
    barrier.resume()
    ipcMain.handle = original
    vi.restoreAllMocks()
  }
})
