import type { Store } from '../../persistence/loading-store/store'
import { captureProfileStore } from '../../persistence/loading-store/store-swap'
import { mainProcessState as state } from '../main-process-state'
import { settleProfileStoreOperationsBeforeQuit } from '../profile-startup/profile-store-exclusion'
import {
  abandonActiveProfileSwitchForQuit,
  stopActiveProfileSwitchForQuit
} from '../profile-startup/profile-switch-budget'
import type { NamedQuitTeardown } from './quit-teardown-deadline'

export type ProfileQuitPrerequisite = {
  readonly ready: Promise<void>
  readonly finalSave: Promise<boolean>
}

/** The existing terminal deadline may abandon a join, but may never steal its durable writer. */
export class ProfileQuitJoin implements ProfileQuitPrerequisite {
  private readonly joined = Promise.withResolvers<void>()
  private readonly decision = Promise.withResolvers<boolean>()
  readonly ready = this.joined.promise
  readonly finalSave = this.decision.promise
  readonly store: Store | null
  private confirmed = false
  private closed = false

  constructor() {
    // Seal queued operations before an abort listener can dispatch any later profile work.
    const pending = settleProfileStoreOperationsBeforeQuit()
    stopActiveProfileSwitchForQuit()
    // No await: a switch cannot commit after stopForward; an earlier synchronous commit owns this Store.
    this.store = state.store ? captureProfileStore(state.store) : null
    void pending.then(() => {
      if (this.closed) {
        return
      }
      this.store?.transitionProfileQuit('sealed')
      this.confirmed = true
      this.joined.resolve()
      this.decision.resolve(true)
    })
  }

  get settled(): boolean {
    return this.confirmed
  }

  abandonPending(): void {
    if (this.confirmed || this.closed) {
      return
    }
    abandonActiveProfileSwitchForQuit()
    this.closed = true
    // Unrelated teardown timeouts cannot invalidate a join/store already confirmed above.
    this.decision.resolve(false)
  }

  finish(): void {
    this.abandonPending()
    this.closed = true
  }
}

/** Browser teardown cannot race an owned cutover or reopen late after the terminal cutoff. */
export function deferProfileQuitTeardowns(
  prerequisite: ProfileQuitPrerequisite | undefined,
  name: string,
  begin: () => NamedQuitTeardown[]
): NamedQuitTeardown[] {
  if (!prerequisite) {
    return begin()
  }
  return [
    {
      name,
      promise: prerequisite.ready.then(() => Promise.all(begin().map((join) => join.promise)))
    }
  ]
}
