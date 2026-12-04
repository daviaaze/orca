import type { OrcaProfileSwitchProgress } from '../../../shared/orca-profiles/profile-action-result'
import { getProfileUIWindows } from './profile-ui-windows'

let active:
  | { profileId: string; progress: OrcaProfileSwitchProgress; cancel: () => boolean }
  | undefined

export function cancelActiveProfileSwitch(profileId: string): boolean {
  return active?.profileId === profileId ? active.cancel() : false
}

export function readActiveProfileSwitch(): OrcaProfileSwitchProgress | null {
  return active?.progress ?? null
}

/** One deadline includes preparation and rollback; an expired rollback keeps its existing fences. */
export class ProfileSwitchBudget {
  private readonly deadline = Date.now() + 60_000
  private readonly cancellation = new AbortController()
  private committed = false
  readonly progress: OrcaProfileSwitchProgress

  constructor(
    readonly profileId: string,
    name: string,
    private readonly caller?: AbortSignal
  ) {
    this.progress = { profileId, name, phase: 'saving', canCancel: true, startedAt: Date.now() }
    active = { profileId, progress: this.progress, cancel: () => this.cancel() }
    this.publish()
  }

  cancel(): boolean {
    if (this.committed || this.cancellation.signal.aborted) {
      return false
    }
    this.cancellation.abort(new Error('orca_profile_switch_canceled'))
    return true
  }

  phase(phase: OrcaProfileSwitchProgress['phase']): void {
    this.progress.phase = phase
    this.publish()
  }

  checkpoint(): void {
    if (Date.now() >= this.deadline) {
      throw new Error('orca_profile_persistence_timeout')
    }
    if (!this.committed && (this.caller?.aborted || this.cancellation.signal.aborted)) {
      throw new Error('orca_profile_switch_canceled')
    }
  }

  commit(): void {
    this.committed = true
    this.progress.canCancel = false
    this.phase('opening')
  }

  async run<T>(operation: (signal: AbortSignal) => Promise<T>, rollback = false): Promise<T> {
    if (!rollback) {
      this.checkpoint()
    }
    const remaining = this.deadline - Date.now()
    if (remaining <= 0) {
      throw new Error('orca_profile_persistence_timeout')
    }
    const timeout = new AbortController()
    const signals = [timeout.signal]
    if (!rollback && !this.committed) {
      signals.push(this.cancellation.signal)
      if (this.caller) {
        signals.push(this.caller)
      }
    }
    const signal = AbortSignal.any(signals)
    const timer = setTimeout(
      () => timeout.abort(new Error('orca_profile_persistence_timeout')),
      remaining
    )
    let onAbort: (() => void) | undefined
    try {
      const { promise: interrupted, reject } = Promise.withResolvers<never>()
      onAbort = () =>
        reject(
          timeout.signal.aborted
            ? new Error('orca_profile_persistence_timeout')
            : new Error('orca_profile_switch_canceled')
        )
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) {
        onAbort()
      }
      const result = await Promise.race([operation(signal), interrupted])
      if (!rollback) {
        this.checkpoint()
      }
      return result
    } finally {
      clearTimeout(timer)
      if (onAbort) {
        signal.removeEventListener('abort', onAbort)
      }
    }
  }

  finish(): void {
    if (active?.progress === this.progress) {
      active = undefined
    }
    this.publish()
  }

  private publish(): void {
    for (const window of getProfileUIWindows()) {
      try {
        if (!window.webContents.isDestroyed()) {
          window.webContents.send(
            'orcaProfiles:switchProgress',
            active?.progress === this.progress ? this.progress : null
          )
        }
      } catch (error) {
        console.warn('[profiles] Switch progress delivery failed:', error)
      }
    }
  }
}
