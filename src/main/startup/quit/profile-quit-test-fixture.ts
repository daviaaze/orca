import { afterEach, beforeEach, vi, type Mock } from 'vitest'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import type { ActiveOrcaProfileState } from '../../orca-profiles/profile-index-store'
import type { ProfileStateStoreFactoryOptions } from '../../persistence/profile-state/startup/profile-state-store-factory'

type QuitEvent = { defaultPrevented: boolean; preventDefault(): void }
type QuitLabState = {
  store: Store | null
  activeOrcaProfile: ActiveOrcaProfileState | null
  isQuitting: boolean
  isServeMode: boolean
  profileStateAdmission: { release(): void } | undefined
  core: { runtime: null; checkpointProfile: Mock; repoMaintenanceShutdown: Promise<void> }
}
const quitLab = vi.hoisted(() => {
  const events: string[] = []
  const state: QuitLabState = {
    store: null,
    activeOrcaProfile: null,
    isQuitting: false,
    isServeMode: false,
    profileStateAdmission: undefined,
    core: { runtime: null, checkpointProfile: vi.fn(), repoMaintenanceShutdown: Promise.resolve() }
  }
  return {
    listeners: new Map<string, (event: QuitEvent) => void>(),
    quit: vi.fn(() => {
      events.push('quit')
    }),
    events,
    releaseAdmission: vi.fn(),
    checkpoint: vi.fn(),
    shutdownStarted: vi.fn(),
    closeCookies: vi.fn(),
    closeLocalRoutes: vi.fn(async () => {
      events.push('browser-routes')
    }),
    closeDocuments: vi.fn(),
    closeExtensions: vi.fn(),
    closeEnvironment: vi.fn(),
    resumeConnector: vi.fn(),
    pauseConnector: vi.fn(),
    reload: vi.fn(),
    createdStores: new Array<Store>(),
    state
  }
})
export { quitLab }
vi.mock('electron', () => ({
  app: {
    on: (name: string, listener: (event: QuitEvent) => void) =>
      quitLab.listeners.set(name, listener),
    quit: quitLab.quit
  },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('../main-process-state', () => ({ mainProcessState: quitLab.state }))
vi.mock('../cloud-startup/main-process-connector-startup', () => ({
  pauseMainProcessConnectorForProfileSwitch: quitLab.pauseConnector
}))
vi.mock('../profile-startup/profile-native-state', () => ({
  prepareProfileNativeState: async () => () => {}
}))
vi.mock('../../network/proxy-settings', () => ({
  applyElectronProxySettings: async () => ({ source: 'none' }),
  awaitProxySessionApplication: async () => true
}))
vi.mock('../../network/electron-default-proxy-session', () => ({ defaultProxySession: () => ({}) }))
vi.mock('../../persistence/profile-state/startup/profile-state-startup-authority', () => ({
  createProfileStateStoreForStartup: (options: ProfileStateStoreFactoryOptions) => {
    const store = createSqliteTestStore(Store, options)
    quitLab.createdStores.push(store)
    return { store }
  }
}))
vi.mock('../profile-startup/profile-ui-windows', () => ({ getProfileUIWindows: () => [] }))
vi.mock('../../ipc/browser/desktop-browser-bridge-reconcile', () => ({
  disposeDesktopBrowserBridgeControl: vi.fn()
}))
vi.mock('../../browser/guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    setBrowserGuestStateChangedListener: vi.fn(),
    setWindowPageRowChangedListener: vi.fn(),
    setOffscreenTabOpener: vi.fn(),
    setServerPagePopupPresenter: vi.fn()
  }
}))
vi.mock('../../dock/unread-badge', () => ({ setUnreadDockBadgeCount: vi.fn() }))
vi.mock('../../tray/system-tray', () => ({ destroySystemTray: quitLab.shutdownStarted }))
vi.mock('../../tray/mac-menu-bar-tray', () => ({ waitForMacMenuBarRetirement: async () => {} }))
vi.mock('../../updater/updater-service-slot', () => ({
  applyTeamPolicyBeforeQuit: vi.fn(),
  isQuittingForUpdate: () => false
}))
vi.mock('../../updater/updater-lifecycle-diagnostics', () => ({ recordUpdaterLifecycle: vi.fn() }))
vi.mock('../../macos-permissions/macos-tcc-prompt-notice', () => ({ stopTccPromptNotice: vi.fn() }))
vi.mock('./window-all-closed-quit-handler', () => ({ installWindowAllClosedHandler: vi.fn() }))
vi.mock('../configure-process', () => ({ isDevParentShutdownRequested: () => true }))
vi.mock('../../core-desktop/desktop-core-quit-fence', () => ({ fenceDesktopCore: vi.fn() }))
vi.mock('../../plugins/installation/plugin-git-repository', () => ({
  abortPluginGitForShutdown: vi.fn()
}))
vi.mock('./host-shutdown-state', () => ({ markHostShuttingDown: vi.fn() }))
vi.mock('../../ipc/pty/provider/kill-all', () => ({
  killAllPty: () => {
    quitLab.events.push('pty')
  }
}))
vi.mock('../../daemon/providers/lifecycle/daemon-provider-state', () => ({
  shutdownDaemon: async () => {},
  disconnectDaemon: async () => {}
}))
vi.mock('../../ipc/ssh/ssh-shutdown-drain', () => ({
  beginSshShutdown: async () => {
    quitLab.events.push('ssh')
  }
}))
vi.mock('../../agent-hooks/server/agent-hook-server', () => ({
  agentHookServer: {
    stop: vi.fn(),
    setPaneKeyAliasPersistenceListener: vi.fn(),
    clearProfilePaneKeyAliases: vi.fn(),
    registerPaneKeyAlias: vi.fn()
  }
}))
vi.mock('../../bots/tool-relay/bot-tool-relay', () => ({ botToolRelay: { close: vi.fn() } }))
vi.mock('../../agent-hooks/wsl-relay/lazy-wsl-hook-relay', () => ({
  disposeLoadedWslHookRelays: vi.fn()
}))
vi.mock('../../runtime/agent-session/installation/structured-agent-session-runtime', () => ({
  stopStructuredAgentSessionRuntime: async () => {}
}))
vi.mock(
  '../../runtime/agent-session/installation/structured-agent-session-runtime-teardown',
  () => ({ setStructuredAgentSessionTeardownTrigger: vi.fn() })
)
vi.mock('../../provider-relay/app-provider-relays', () => ({
  beginProviderRelayQuit: vi.fn(),
  providerRelayDetachesSettled: async () => {}
}))
vi.mock('../../runtime/files/watch/file-watcher-leases', () => ({
  awaitRuntimeFileWatcherUnsubscribes: async () => {}
}))
vi.mock('../../runtime/rpc/server/runtime-metadata', () => ({
  clearRuntimeMetadataIfOwned: vi.fn()
}))
vi.mock('../../workspaces/removal/worktree-removal-lifetime', () => ({
  worktreeRemovalLifetime: { close: async () => {} }
}))
vi.mock('../../connector-cloud/connector-turn-events', () => ({
  ConnectorTurnEvents: { settled: async () => {} }
}))
vi.mock('../../workspaces/cleanup/workspace-cleanup-runner-registry', () => ({
  getWorkspaceCleanupRunner: vi.fn()
}))
vi.mock('./filesystem-watcher-quit-shutdown', () => ({
  shutdownWatchersOnce: async () => {
    quitLab.events.push('watchers')
  }
}))
vi.mock('../../codex/history/index/codex-state-db-backfill-recovery', () => ({
  stopCodexStateDbBackfillRecoveries: async () => {}
}))
vi.mock('../../codex/history/shared-store/codex-account-history-index', () => ({
  stopCodexAccountHistoryWork: async () => {}
}))
vi.mock('../../browser/cookies/session-restore/browser-session-cookie-restore', () => ({
  flushBrowserSessionCookiesOnQuit: quitLab.closeCookies
}))
vi.mock('../../browser/routing/local-host-partitions/local-ssh-browser-route', () => ({
  closeAllLocalSshBrowserRoutes: quitLab.closeLocalRoutes
}))
vi.mock('../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime', () => ({
  shutdownPairedRuntimeBrowserClientHosts: async () => {}
}))
vi.mock('../../ports/paired-forwards/paired-port-forwards', () => ({
  closeAllPairedPortForwards: async () => {}
}))
vi.mock('../../updater/lifecycle/serve-supervisor-install-park', () => ({
  pendingServeSupervisorQuitCommit: async () => {}
}))
vi.mock(
  '../../browser/extensions/profile-storage/browser-extension-profile-document-store',
  () => ({ closeBrowserExtensionProfileDocumentStores: quitLab.closeDocuments })
)
vi.mock('../../browser/extensions/profile-storage/browser-extension-profile-state-store', () => ({
  closeBrowserExtensionProfileStateStore: quitLab.closeExtensions
}))
vi.mock(
  '../../../shared/remote-runtime/host-store/runtime-environment-store-worker-client',
  () => ({ closeEnvironmentStore: quitLab.closeEnvironment })
)
vi.mock('../../telemetry/client', () => ({ shutdownTelemetry: async () => {} }))
vi.mock('../../observability/index', () => ({ shutdownObservability: async () => {} }))

export function emitQuitEvent(name: string): void {
  const listener = quitLab.listeners.get(name)
  if (!listener) {
    throw new Error(`Missing quit event handler: ${name}`)
  }
  listener({
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true
    }
  })
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  quitLab.listeners.clear()
  quitLab.events.length = 0
  quitLab.closeCookies.mockReset().mockResolvedValue(undefined)
  quitLab.state.activeOrcaProfile = null
  quitLab.createdStores.length = 0
  quitLab.pauseConnector.mockReset().mockResolvedValue(quitLab.resumeConnector)
  quitLab.state.store = null
  quitLab.state.isQuitting = false
  quitLab.state.profileStateAdmission = { release: quitLab.releaseAdmission }
  quitLab.state.core.checkpointProfile.mockImplementation(async (store: Store | null) => {
    quitLab.checkpoint(store)
    await store?.flushPendingOrThrowAsync()
  })
})
afterEach(async () => {
  vi.useRealTimers()
  // The module is reloaded above so each case gets an independent terminal quit seal.
  const { stopTccPromptNotice } = await import('../../macos-permissions/macos-tcc-prompt-notice')
  process.removeListener('exit', stopTccPromptNotice)
  await closeTestStores()
  vi.restoreAllMocks()
})
