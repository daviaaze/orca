import type { IpcMainInvokeEvent } from 'electron'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { ensureActiveOrcaProfile } from '../../orca-profiles/profile-index-store'
import {
  getOrcaProfileIndexPath,
  initOrcaProfilePaths
} from '../../orca-profiles/profile-storage-paths'
import { OrcaAccountService } from '../../orca-profiles/orca-account-service'
import {
  resetManagedPolicyStateForTests,
  setManagedPolicyStateForTests
} from '../../orca-profiles/managed-policy/managed-policy-state'
import type { IpcHandleListener } from '../lazy-ipc-handle-group'
import { registerOrcaProfileActionHandlers } from './orca-profile-action-handlers'
import { syncProfileDesktopEntries } from '../../window/desktop-integration/profile-desktop-entries'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))

let directory = ''

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-managed-create-'))
  vi.stubEnv('XDG_DATA_HOME', join(directory, 'xdg'))
  installFakeAppEnvironment({ getPath: () => directory })
  initOrcaProfilePaths()
  setManagedPolicyStateForTests({
    status: 'active',
    policy: { requireSignIn: true, offlineGraceHours: 72, source: 'dev-override' }
  })
})

afterEach(async () => {
  await syncProfileDesktopEntries(directory)
  resetManagedPolicyStateForTests()
  await closeTestStores()
  removeTreeSync(directory)
  vi.unstubAllEnvs()
})

it.each([undefined, { name: 'Named local profile' }])(
  'refuses managed local creation without modifying the profile index: %j',
  (args) => {
    const active = ensureActiveOrcaProfile(directory)
    const store = createSqliteTestStore(Store, {
      profileId: active.profile.id,
      dataFile: active.dataFile
    })
    const account = new OrcaAccountService({
      userDataPath: () => directory,
      openBrowser: async () => {
        throw new Error('Managed local creation must not open a sign-in flow')
      }
    })
    const handlers = new Map<string, IpcHandleListener>()
    registerOrcaProfileActionHandlers(
      store,
      account,
      {},
      {
        handle: (channel, listener) => {
          handlers.set(channel, listener)
        }
      }
    )
    const create = handlers.get('orcaProfiles:createLocal')
    if (!create) {
      throw new Error('Local profile creation is unavailable')
    }
    const indexPath = getOrcaProfileIndexPath(directory)
    const before = readFileSync(indexPath, 'utf8')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the create handler never reads the invoke event.
    const event = {} as IpcMainInvokeEvent

    expect(() => create(event, args)).toThrow('local_profile_disabled_by_managed_policy')
    expect(readFileSync(indexPath, 'utf8')).toBe(before)
  }
)
