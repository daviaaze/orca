import { afterEach, beforeEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { makeSwappableStore } from '../../persistence/loading-store/store-swap'
import * as index from '../../orca-profiles/profile-index-store'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { mainProcessState } from '../main-process-state'
import * as admission from '../../browser/sessions/browser-profile-admission'
import { pauseProfileOperations } from '../../persistence/loading-store/profile-operation-admission'
import type { ProfileStateStoreFactoryOptions } from '../../persistence/profile-state/startup/profile-state-store-factory'

const browser = vi.hoisted(() => ({
  prepare: vi.fn(),
  restore: vi.fn(),
  restoreContext: vi.fn(),
  publish: vi.fn(),
  contextReady: true,
  recreate: false
}))
const native = vi.hoisted(() => ({ apply: vi.fn() }))
const connector = vi.hoisted(() => ({ pause: vi.fn(), resume: vi.fn() }))
const proxy = vi.hoisted(() => ({ apply: vi.fn(), readiness: vi.fn() }))
export { browser, native, connector, proxy }
export const createdStores: Store[] = []
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./profile-ui-windows', () => ({ getProfileUIWindows: () => [] }))
vi.mock('../main-process-state', () => ({
  mainProcessState: {
    store: null,
    activeOrcaProfile: null,
    isQuitting: false,
    isServeMode: false,
    core: {}
  }
}))
vi.mock('../../persistence/profile-state/startup/profile-state-startup-authority', () => ({
  createProfileStateStoreForStartup: (options: ProfileStateStoreFactoryOptions) => {
    const store = createSqliteTestStore(Store, options)
    vi.spyOn(store, 'abortProfileWritesAsync')
    createdStores.push(store)
    return { store }
  }
}))
vi.mock('../cloud-startup/main-process-connector-startup', () => ({
  pauseMainProcessConnectorForProfileSwitch: connector.pause
}))
vi.mock('./profile-native-state', () => ({ prepareProfileNativeState: async () => native.apply }))
vi.mock('../../network/proxy-settings', () => ({
  applyElectronProxySettings: proxy.apply,
  awaitProxySessionApplication: proxy.readiness
}))
vi.mock('../../network/electron-default-proxy-session', () => ({ defaultProxySession: () => ({}) }))
vi.mock('../../browser/sessions/browser-profile-cutover', () => ({
  BrowserProfileCutover: class {
    constructor(private readonly barrier: admission.BrowserProfileOperationBarrier) {}
    prepare = browser.prepare
    restore = browser.restore
    restoreContext = browser.restoreContext
    publish = browser.publish
    get recreateOutgoingWindows(): boolean {
      return browser.recreate
    }
    get outgoingContextReady(): boolean {
      return browser.contextReady
    }
    resume(): void {
      this.barrier.resume()
    }
  }
}))

export let directory = ''
export let outgoing: Store
export let destination = ''
let barrier: admission.BrowserProfileOperationBarrier | undefined
const pauseBrowser = admission.pauseBrowserProfileOperations
beforeEach(() => {
  barrier = undefined
  createdStores.length = 0
  vi.spyOn(admission, 'pauseBrowserProfileOperations').mockImplementation(() => {
    barrier = pauseBrowser()
    return barrier
  })
  directory = mkdtempSync(join(tmpdir(), 'orca-switch-budget-'))
  installFakeAppEnvironment({ getPath: () => directory })
  initOrcaProfilePaths()
  const active = index.ensureActiveOrcaProfile(directory)
  outgoing = createSqliteTestStore(Store, {
    profileId: active.profile.id,
    dataFile: active.dataFile
  })
  mainProcessState.store = makeSwappableStore(outgoing)
  mainProcessState.activeOrcaProfile = active
  destination = index.createLocalOrcaProfile({ name: 'B' }, directory).profile.id
  browser.prepare.mockReset().mockResolvedValue(undefined)
  browser.restore.mockReset().mockResolvedValue(undefined)
  browser.restoreContext.mockReset().mockResolvedValue(undefined)
  browser.contextReady = true
  browser.recreate = false
  browser.publish.mockReset()
  native.apply.mockReset()
  connector.resume.mockReset()
  connector.pause.mockReset().mockResolvedValue(connector.resume)
  proxy.apply.mockReset().mockResolvedValue({ source: 'none' })
  proxy.readiness.mockReset().mockResolvedValue(true)
  vi.spyOn(admission, 'hasBrowserProfileOwner').mockReturnValue(true)
})
afterEach(async () => {
  vi.restoreAllMocks()
  barrier?.resume()
  pauseProfileOperations().resume()
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})
