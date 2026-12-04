import type { Store } from '../../persistence/loading-store/store'
import type { ActiveOrcaProfileState } from '../../orca-profiles/profile-index-store'
import type { ProfileStateMaintenance } from '../../persistence/loading-store/profile-writing/profile-state-authority'
import type { BrowserProfileOperationBarrier } from '../../browser/sessions/browser-profile-admission'
import type { BrowserProfileCutover } from '../../browser/sessions/browser-profile-cutover'
import type { ProfileSwitchBudget } from './profile-switch-budget'
import { holdProfileStoreRecovery } from './profile-store-exclusion'
import { requireProfileBrowserRestart } from './profile-switch-health'

/** Handles belong here before a forward completion can observe cancellation or expiry. */
export class ProfileSwitchContext {
  destination: Store | undefined
  maintenance: ProfileStateMaintenance | undefined
  releaseWindows: ((committed?: boolean) => void) | undefined
  resumeConnector: (() => void) | undefined
  resumeProfileOperations: (() => void) | undefined
  browserOperations: BrowserProfileOperationBarrier | undefined
  browserCutover: BrowserProfileCutover | undefined
  committed = false
  alreadyActive = false
  warning = false
  storeReady = true
  proxyReady = true
  proxyChanged = false
  destinationSettled = true
  browserReady = true
  canResumeProfile = false
  keepBrowserFence = false
  forwardFailure: unknown
  rollbackFailure: Error | undefined
  private recoveryDeclared = false
  private releaseRecovery: (() => void) | undefined

  constructor(
    readonly profileId: string,
    readonly currentStore: Store,
    readonly outgoing: ActiveOrcaProfileState,
    readonly userDataPath: string,
    readonly budget: ProfileSwitchBudget,
    private readonly reportRecovery: (error: Error) => void
  ) {}

  readonly reportCompletionFailure = (error: unknown): void => {
    this.warning = true
    console.warn('[profile-swap] Profile committed; some services need a restart:', error)
  }

  declareRecovery(): void {
    if (this.budget.quitting) {
      return
    }
    if (!this.recoveryDeclared) {
      this.recoveryDeclared = true
      // Install before responding: another sender must not open a writer while cleanup is still live.
      this.releaseRecovery = holdProfileStoreRecovery(this)
      this.budget.recovery()
    }
    this.releaseRecoveredUi()
    this.reportRecovery(
      new Error(
        this.canResumeProfile && !this.browserReady
          ? 'orca_browser_profile_rollback_failed_restart_required'
          : 'orca_profile_rollback_failed'
      )
    )
  }

  releaseRecoveredUi(): void {
    if (this.budget.quitting) {
      return
    }
    if (!this.recoveryDeclared || !this.canResumeProfile) {
      return
    }
    if (this.browserCutover && !this.browserReady) {
      this.keepBrowserFence = true
      requireProfileBrowserRestart()
    }
    // A's independently restored store/context may serve unrelated UI while browser cleanup stays owned.
    this.budget.finish()
  }

  complete(): void {
    if (this.budget.quitting) {
      this.releaseRecovery?.()
      this.budget.finish()
      return
    }
    if (!this.canResumeProfile) {
      this.declareRecovery()
      return
    }
    this.releaseRecovery?.()
    this.releaseRecovery = undefined
    this.budget.finish()
  }
}
