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
  applyElectronProxySettings,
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

export class BrowserProfileCutover {
  private readonly outgoing = browserSessionProfileConfiguration()
  private work: Promise<void> | null = null
  private restoreHosts: (() => Promise<void>) | null = null
  private publishPrepared: (() => void) | null = null
  private retirement: 'untouched' | 'uncertain' | 'retired' = 'untouched'

  constructor(
    private readonly admission: BrowserProfileOperationBarrier,
    private readonly outgoingSettings: () => GlobalSettings,
    private readonly runtime: Pick<
      RuntimeBrowserCommandHost,
      'getOffscreenBrowserBackend' | 'getAgentBrowserBridge'
    > | null,
    private readonly profileWork: Promise<void>
  ) {
    if (!this.outgoing) {
      throw new Error('orca_browser_profile_owner_unavailable')
    }
  }

  get recreateOutgoingWindows(): boolean {
    return this.retirement !== 'untouched'
  }

  prepare(
    incoming: BrowserSessionRegistryProfileOptions,
    settings: GlobalSettings,
    tabs: SavedBrowserTabsSource
  ): Promise<void> {
    this.work = this.prepareOwnership(incoming, settings, tabs)
    return this.work
  }

  publish(): void {
    if (!this.publishPrepared) {
      throw new Error('orca_browser_profile_not_prepared')
    }
    this.publishPrepared()
  }

  async restore(): Promise<void> {
    await this.work?.catch(() => {})
    if (this.retirement === 'untouched') {
      return
    }
    if (this.retirement !== 'retired') {
      throw new Error('orca_browser_profile_rollback_drain_failed')
    }
    await this.admission.drain()
    const settings = this.outgoingSettings()
    await applyElectronProxySettings(settings)
    await applyBrowserSessionProxies(browserSessionRegistry.listProfiles(), settings)
    await this.restoreHosts?.()
  }

  resume(): void {
    this.admission.resume()
  }

  private async prepareOwnership(
    incoming: BrowserSessionRegistryProfileOptions,
    settings: GlobalSettings,
    tabs: SavedBrowserTabsSource
  ): Promise<void> {
    const outgoingId = this.outgoing!.orcaProfileId
    // Refuse live-only state immediately rather than wait on its now-fenced replies; recheck after draining.
    assertBrowserProfileGuestsRestorable(outgoingId, this.runtime?.getAgentBrowserBridge() ?? null)
    // No destructive cancellation is allowed before the last admitted command and child settles.
    await this.admission.drain()
    await this.profileWork
    const bridge = this.runtime?.getAgentBrowserBridge() ?? null
    const offscreen = this.runtime?.getOffscreenBrowserBackend()
    assertBrowserProfileGuestsRestorable(outgoingId, bridge)
    if (offscreen) {
      if (!offscreen.assertCanSuspendForProfileSwitch || !offscreen.suspendForProfileSwitch) {
        throw new Error('orca_browser_profile_teardown_unsupported')
      }
      offscreen.assertCanSuspendForProfileSwitch()
    }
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
    await closeBrowserProfileGuests(outgoingId, bridge)
    dropBrowserExtensionIdleState({})
    await detachBrowserExtensionsFromAllProfileSessions()
    await this.admission.drain()
    await browserRouteSessionRegistry.retireAll()
    await suspendLocalSshBrowserPartitions()
    cancelBrowserExtensionIdleChecks()
    const sessions = browserProfileSessions(outgoingId)
    // Sessions outlive guests and service workers: keep their request fences, never retire their jars.
    for (const target of sessions) {
      installBrowserSessionRequestGate(target)
    }
    const disconnected = await Promise.allSettled(
      sessions.map(async (target) => {
        await target.closeAllConnections()
        clearProxySessionCredentials(target)
        target.flushStorageData()
        await target.cookies.flushStore()
      })
    )
    assertSettled(disconnected, 'Browser profile network drain failed')
    this.retirement = 'retired'
    const flushed = await Promise.allSettled([
      flushBrowserSessionCookiesForProfileSwitch(),
      getBrowserExtensionProfileStateStore().flush(),
      getBrowserExtensionSyncStorageStore().flush(),
      getBrowserExtensionDnrStore().flush()
    ])
    assertSettled(flushed, 'Browser profile persistence failed')

    const prepared = await prepareBrowserSessionRegistryForOrcaProfile(
      incoming,
      browserProfileWasMaterialized(incoming.orcaProfileId)
    )
    const publishExtensions = prepareBrowserExtensionProfile({
      enabled: settings.browserExtensionsEnabled !== false,
      savedBrowserTabs: tabs
    })
    // Once Chromium has opened a jar, a subsequent attempt must not replay a cold DB import.
    markBrowserProfileMaterialized(incoming.orcaProfileId)
    const ready = await Promise.allSettled(
      prepared.profiles.map(async (profile) => {
        const target = session.fromPartition(profile.partition)
        ownBrowserProfileSession(target, incoming.orcaProfileId)
        await installBrowserSessionPartitionPolicies(profile, {
          applyAppWideProxy: false,
          sitePermissionMemory: captureBrowserSitePermissionMemory(
            profile.id,
            incoming.profileDirectory
          )
        })
        await applyProxySettingsToSession(target, settings)
      })
    )
    const preparationFailures = ready.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    )
    if (preparationFailures.length) {
      throw new AggregateError(preparationFailures, 'Browser profile preparation failed')
    }
    await restoreBrowserSessionCookies(prepared.profiles, incoming.profileDirectory)
    await applyElectronProxySettings(settings)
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
