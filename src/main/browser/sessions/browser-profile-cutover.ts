import { session } from 'electron'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { SavedBrowserTabsSource } from '../extensions/tabs-and-windows/browser-extension-discarded-tabs'
import type { BrowserSessionRegistryProfileOptions } from './profiles/browser-session-registry'
import type { RuntimeBrowserCommandHost } from '../../runtime/browser/commands/browser-command-contracts'
import {
  assertBrowserProfileGuestsRestorable,
  closeBrowserProfileGuests
} from './browser-profile-guests'
import {
  browserProfileSessions,
  ownBrowserProfileSession,
  type BrowserProfileOperationBarrier
} from './browser-profile-admission'
import { browserSessionRegistry } from './profiles/browser-session-registry'
import { prepareBrowserSessionRegistryForOrcaProfile } from './profiles/browser-session-registry-preparation'
import {
  browserSessionProfileConfiguration,
  browserProfileWasMaterialized,
  markBrowserProfileMaterialized,
  publishBrowserSessionProfile
} from './browser-session-startup'
import { installBrowserSessionPartitionPolicies } from './partition-policies/browser-session-partition-policies'
import { installBrowserSessionRequestGate } from './requests/browser-session-request-gate'
import { applyBrowserSessionProxies } from './proxy/browser-session-proxy'
import {
  applyProxySettingsToSession,
  clearProxySessionCredentials
} from '../../network/proxy-settings'
import {
  flushBrowserSessionCookiesForProfileSwitch,
  restoreBrowserSessionCookies
} from '../cookies/session-restore/browser-session-cookie-restore'
import { captureBrowserSitePermissionMemory } from '../site-settings/permissions/browser-site-permission-store'
import { browserRouteSessionRegistry } from '../routing/sessions/browser-route-session-runtime'
import { suspendLocalSshBrowserPartitions } from '../routing/local-host-partitions/local-ssh-browser-partitions'
import { suspendPairedRuntimeBrowserClientHosts } from '../client-hosts/lifecycle/paired-runtime-browser-client-host-runtime'
import { detachBrowserExtensionsFromAllProfileSessions } from '../extensions/profile-sessions/browser-extension-session-loader'
import { cancelBrowserExtensionIdleChecks } from '../extensions/profile-sessions/browser-extension-idle-profiles'
import { dropBrowserExtensionIdleState } from '../extensions/profile-sessions/browser-extension-idle-kept-state'
import { getBrowserExtensionProfileStateStore } from '../extensions/profile-storage/browser-extension-profile-state-store'
import { getBrowserExtensionSyncStorageStore } from '../extensions/profile-storage/browser-extension-sync-storage-store'
import { getBrowserExtensionDnrStore } from '../extensions/declarative-net-request/session/browser-extension-dnr-store'
import { prepareBrowserExtensionProfile } from '../extensions/browser-extension-startup'
import { applyProfileSwitchProxy } from './profile-switch-proxy'

export class BrowserProfileCutover {
  private readonly outgoing = browserSessionProfileConfiguration()
  private work: Promise<void> | null = null
  private restoreHosts: (() => Promise<void>) | null = null
  private publishPrepared: (() => void) | null = null
  private retirement: 'untouched' | 'uncertain' | 'retired' = 'untouched'
  private outgoingProxyReady = true
  private restoringContext: Promise<void> | null = null
  private restoring: Promise<void> | null = null

  constructor(
    private readonly admission: BrowserProfileOperationBarrier,
    private readonly outgoingSettings: () => GlobalSettings,
    private readonly runtime: Pick<
      RuntimeBrowserCommandHost,
      'getOffscreenBrowserBackend' | 'getAgentBrowserBridge'
    > | null,
    private readonly profileWork: Promise<void>,
    private readonly isQuitting: () => boolean = () => false
  ) {
    if (!this.outgoing) {
      throw new Error('orca_browser_profile_owner_unavailable')
    }
  }

  get recreateOutgoingWindows(): boolean {
    return this.retirement !== 'untouched'
  }
  get outgoingContextReady(): boolean {
    return this.outgoingProxyReady
  }

  prepare(
    incoming: BrowserSessionRegistryProfileOptions,
    settings: GlobalSettings,
    tabs: SavedBrowserTabsSource,
    signal: AbortSignal,
    beforeTeardown: () => void
  ): Promise<void> {
    this.work = this.prepareOwnership(incoming, settings, tabs, signal, beforeTeardown)
    return this.work
  }

  publish(): void {
    this.throwIfQuitting()
    if (!this.publishPrepared) {
      throw new Error('orca_browser_profile_not_prepared')
    }
    this.publishPrepared()
  }

  restoreContext(): Promise<void> {
    this.restoringContext ??= (async () => {
      // The caller owns preparation's failure; its last possible B proxy update must settle first.
      await this.work?.catch(() => {})
      if (this.isQuitting() || this.outgoingProxyReady) {
        return
      }
      if (!(await applyProfileSwitchProxy(this.outgoingSettings()))) {
        throw new Error('orca_browser_profile_rollback_drain_failed')
      }
      this.outgoingProxyReady = true
    })()
    return this.restoringContext
  }

  restore(): Promise<void> {
    this.restoring ??= (async () => {
      await this.restoreContext()
      if (this.isQuitting() || this.retirement === 'untouched') {
        return
      }
      const restoreHosts = this.restoreHosts
      this.restoreHosts = null
      const results = await Promise.allSettled([
        restoreHosts ? restoreHosts() : Promise.resolve(),
        (async () => {
          if (this.retirement !== 'retired') {
            throw new Error('orca_browser_profile_rollback_drain_failed')
          }
          await this.admission.drain()
          if (this.isQuitting()) {
            return
          }
          await applyBrowserSessionProxies(
            browserSessionRegistry.listProfiles(),
            this.outgoingSettings()
          )
        })()
      ])
      if (results.some((result) => result.status === 'rejected')) {
        throw new Error('orca_browser_profile_rollback_drain_failed', {
          cause: new AggregateError(
            results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : [])),
            'Browser profile rollback cleanup failures'
          )
        })
      }
    })()
    return this.restoring
  }

  resume(): void {
    if (!this.isQuitting()) {
      this.admission.resume()
    }
  }

  private throwIfQuitting(): void {
    if (this.isQuitting()) {
      throw new Error('orca_profile_switch_quitting')
    }
  }

  private async prepareOwnership(
    incoming: BrowserSessionRegistryProfileOptions,
    settings: GlobalSettings,
    tabs: SavedBrowserTabsSource,
    signal: AbortSignal,
    beforeTeardown: () => void
  ): Promise<void> {
    signal?.throwIfAborted()
    const outgoingId = this.outgoing!.orcaProfileId
    // Refuse live-only state immediately rather than wait on its now-fenced replies; recheck after draining.
    assertBrowserProfileGuestsRestorable(outgoingId, this.runtime?.getAgentBrowserBridge() ?? null)
    // No destructive cancellation is allowed before the last admitted command and child settles.
    await this.admission.drain()
    signal?.throwIfAborted()
    await this.profileWork
    signal?.throwIfAborted()
    const bridge = this.runtime?.getAgentBrowserBridge() ?? null
    const offscreen = this.runtime?.getOffscreenBrowserBackend()
    assertBrowserProfileGuestsRestorable(outgoingId, bridge)
    if (offscreen) {
      if (!offscreen.assertCanSuspendForProfileSwitch || !offscreen.suspendForProfileSwitch) {
        throw new Error('orca_browser_profile_teardown_unsupported')
      }
      offscreen.assertCanSuspendForProfileSwitch()
    }
    signal?.throwIfAborted()
    beforeTeardown()
    cancelBrowserExtensionIdleChecks()
    this.retirement = 'uncertain'
    const stopped = await Promise.allSettled([
      suspendPairedRuntimeBrowserClientHosts(),
      offscreen?.suspendForProfileSwitch?.()
    ])
    if (stopped[0].status === 'fulfilled') {
      this.restoreHosts = stopped[0].value
    }
    assertSettled(stopped, 'Browser profile teardown failed')
    this.throwIfQuitting()
    // Once retirement starts, finish its owned teardown/checkpoint before observing cancellation.
    await closeBrowserProfileGuests(outgoingId, bridge)
    this.throwIfQuitting()
    dropBrowserExtensionIdleState({})
    await detachBrowserExtensionsFromAllProfileSessions()
    this.throwIfQuitting()
    await this.admission.drain()
    this.throwIfQuitting()
    await browserRouteSessionRegistry.retireAll()
    this.throwIfQuitting()
    await suspendLocalSshBrowserPartitions()
    this.throwIfQuitting()
    cancelBrowserExtensionIdleChecks()
    const sessions = browserProfileSessions(outgoingId)
    // Sessions outlive guests and service workers: keep their request fences, never retire their jars.
    for (const target of sessions) {
      installBrowserSessionRequestGate(target)
    }
    const disconnected = await Promise.allSettled(
      sessions.map(async (target) => {
        await target.closeAllConnections()
        this.throwIfQuitting()
        clearProxySessionCredentials(target)
        target.flushStorageData()
        await target.cookies.flushStore()
      })
    )
    assertSettled(disconnected, 'Browser profile network drain failed')
    this.throwIfQuitting()
    this.retirement = 'retired'
    const flushed = await Promise.allSettled([
      flushBrowserSessionCookiesForProfileSwitch(),
      getBrowserExtensionProfileStateStore().flush(),
      getBrowserExtensionSyncStorageStore().flush(),
      getBrowserExtensionDnrStore().flush()
    ])
    assertSettled(flushed, 'Browser profile persistence failed')
    signal?.throwIfAborted()
    const prepared = await prepareBrowserSessionRegistryForOrcaProfile(
      incoming,
      browserProfileWasMaterialized(incoming.orcaProfileId)
    )
    // Once Chromium has opened a jar, a subsequent attempt must not replay a cold DB import.
    markBrowserProfileMaterialized(incoming.orcaProfileId)
    signal?.throwIfAborted()
    const publishExtensions = prepareBrowserExtensionProfile({
      enabled: settings.browserExtensionsEnabled !== false,
      savedBrowserTabs: tabs
    })
    const ready = await Promise.allSettled(
      prepared.profiles.map(async (profile) => {
        signal?.throwIfAborted()
        const target = session.fromPartition(profile.partition)
        ownBrowserProfileSession(target, incoming.orcaProfileId)
        await installBrowserSessionPartitionPolicies(profile, {
          applyAppWideProxy: false,
          sitePermissionMemory: captureBrowserSitePermissionMemory(
            profile.id,
            incoming.profileDirectory
          )
        })
        signal?.throwIfAborted()
        await applyProxySettingsToSession(target, settings)
      })
    )
    const failures = ready.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    )
    if (failures.length) {
      throw new AggregateError(failures, 'Browser profile preparation failed')
    }
    signal?.throwIfAborted()
    await restoreBrowserSessionCookies(prepared.profiles, incoming.profileDirectory)
    signal?.throwIfAborted()
    const applied = await applyProfileSwitchProxy(settings, () => {
      this.outgoingProxyReady = false
    })
    if (!applied) {
      throw new Error('Browser profile preparation failed')
    }
    signal?.throwIfAborted()
    this.publishPrepared = () => {
      prepared.publish()
      publishBrowserSessionProfile(incoming)
      publishExtensions()
    }
  }
}

function assertSettled(results: PromiseSettledResult<unknown>[], message: string): void {
  const failures = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : []
  )
  if (failures.length) {
    throw new AggregateError(failures, message)
  }
}
