import type { NamedQuitTeardown } from '../startup/quit/quit-teardown-deadline'
import type { ProfileQuitPrerequisite } from '../startup/quit/profile-quit-join'

/** Native steps that sit between core steps today; each runs synchronously at its point. */
export type DesktopCoreShutdownNative = {
  /** Before schedulers, plugins and sessions stop: native observers, diagnostics and tray. */
  afterPushStopped(): void
  /** No writer may close until its exclusive owner joins; cutoff still permits no-save transport teardown. */
  profileQuit?: ProfileQuitPrerequisite
  /** Before emulator stop and the final save: browser guests, cookies and routes. */
  retireBrowsers(): NamedQuitTeardown[]
  /** After the final-save chain starts: the usage child and paired browser client hosts. */
  stopUsageBackend(): Promise<void> | undefined
  retireBrowserClientHosts(): NamedQuitTeardown[]
  /** Dev-parent death leaves its temporary profile ownerless, so the daemon is shut down instead. */
  isDevParentShutdown(): boolean
}
