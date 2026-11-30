import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import { deleteOrcaProfile } from '../orca-profiles/profile-deletion'
import {
  createLocalOrcaProfile,
  ensureActiveOrcaProfile,
  setActiveOrcaProfile
} from '../orca-profiles/profile-index-store'
import {
  getOrcaProfileDirectory,
  initOrcaProfilePaths
} from '../orca-profiles/profile-storage-paths'
import { pauseProfileOperations } from '../persistence/loading-store/profile-operation-admission'
import { runExclusiveProfileStoreOperation } from '../startup/profile-startup/profile-store-exclusion'
import { installProfileIpcAdmission } from './install-profile-ipc-admission'
import { registerOrcaProfileEditHandlers } from './profiles/orca-profile-edit-handlers'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))

it('lets a queued deletion wait for switch cutover without joining that switch drain', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-delete-switch-'))
  const originalHandle = ipcMain.handle
  const listeners = new Map<string, Parameters<typeof ipcMain.handle>[1]>()
  const entered = Promise.withResolvers<void>()
  const drain = Promise.withResolvers<void>()
  const abortDrain = Promise.withResolvers<'self-wait'>()
  let timer: NodeJS.Timeout | undefined
  let switchOperation: Promise<string> | undefined
  let deletion: Promise<unknown> | undefined
  try {
    vi.useFakeTimers()
    installFakeAppEnvironment({ getPath: () => directory })
    initOrcaProfilePaths()
    ensureActiveOrcaProfile(directory)
    const profileId = createLocalOrcaProfile({ name: 'Switch target' }, directory).profile.id
    const marker = join(getOrcaProfileDirectory(profileId, directory), 'marker')
    writeFileSync(marker, 'keep')
    vi.mocked(ipcMain.handle).mockImplementation((channel, listener) => {
      listeners.set(channel, listener)
    })
    installProfileIpcAdmission()
    registerOrcaProfileEditHandlers()
    const listener = listeners.get('orcaProfiles:delete')
    if (!listener) {
      throw new Error('delete handler missing')
    }
    switchOperation = runExclusiveProfileStoreOperation(async () => {
      entered.resolve()
      await drain.promise
      const barrier = pauseProfileOperations()
      try {
        const outcome = await Promise.race([
          barrier.drained.then(() => 'drained'),
          abortDrain.promise
        ])
        if (outcome === 'drained') {
          setActiveOrcaProfile(profileId, directory)
        }
        return outcome
      } finally {
        barrier.resume()
      }
    })
    await entered.promise
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the delete handler never reads the invoke event.
    const event = {} as IpcMainInvokeEvent
    deletion = Promise.resolve(listener(event, { profileId }))
    const deleteOutcome = deletion.then(
      () => 'deleted',
      (error: unknown) => (error instanceof Error ? error.message : 'unknown')
    )
    drain.resolve()
    timer = setTimeout(() => abortDrain.resolve('self-wait'), 100)
    await vi.advanceTimersByTimeAsync(100)

    expect(await switchOperation).toBe('drained')
    expect(await deleteOutcome).toBe('orca_profile_delete_blocked_active')
    expect(readFileSync(marker, 'utf8')).toBe('keep')
  } finally {
    drain.resolve()
    abortDrain.resolve('self-wait')
    await switchOperation?.catch(() => {})
    await deletion?.catch(() => {})
    clearTimeout(timer)
    ipcMain.handle = originalHandle
    vi.useRealTimers()
    vi.restoreAllMocks()
    removeTreeSync(directory)
  }
})

it('does not recreate a profile when its switch queues behind deletion', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-switch-delete-'))
  let deletion: Promise<unknown> | undefined
  let switching: Promise<unknown> | undefined
  try {
    installFakeAppEnvironment({ getPath: () => directory })
    ensureActiveOrcaProfile(directory)
    const profileId = createLocalOrcaProfile({ name: 'Discard' }, directory).profile.id
    deletion = runExclusiveProfileStoreOperation(() =>
      deleteOrcaProfile(profileId, { userDataPath: directory })
    )
    switching = runExclusiveProfileStoreOperation(async () =>
      setActiveOrcaProfile(profileId, directory)
    )
    const switchOutcome = switching.then(
      () => 'switched',
      (error: unknown) => (error instanceof Error ? error.message : 'unknown')
    )

    await deletion

    expect(await switchOutcome).toBe('unknown_orca_profile')
    expect(existsSync(getOrcaProfileDirectory(profileId, directory))).toBe(false)
  } finally {
    await Promise.allSettled([deletion, switching])
    removeTreeSync(directory)
  }
})
