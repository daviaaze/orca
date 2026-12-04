import { randomUUID } from 'node:crypto'
import type { OrcaProfileSwitchProgress } from '../../../shared/orca-profiles/profile-action-result'
import { getProfileUIWindows } from './profile-ui-windows'

type ProfileSwitchQuitPersistence = { request(): void; abandon(): void }

let active:
  | {
      progress: OrcaProfileSwitchProgress
      cancel: () => boolean
      quit: () => void
      abandon: () => void
    }
  | undefined
let cleanupOwners: Set<ProfileSwitchBudget> | undefined

/** Will-quit is terminal, unlike a renderer-vetoable before-quit. Hidden late cleanup is still owned. */
export function stopActiveProfileSwitchForQuit(): void {
  active?.quit()
  cleanupOwners?.forEach((budget) => budget.stopForQuit())
}

/** The terminal deadline permanently vetoes any still-owned persistence readmission. */
export function abandonActiveProfileSwitchForQuit(): void {
  active?.abandon()
  cleanupOwners?.forEach((budget) => budget.abandonForQuit())
}

export function cancelActiveProfileSwitch(profileId: string, requestId: string): boolean {
  return active?.progress.profileId === profileId && active.progress.requestId === requestId
    ? active.cancel()
    : false
}

export function readActiveProfileSwitch(): OrcaProfileSwitchProgress | null {
  return active?.progress ?? null
}

/** The forward deadline never discards ownership; cleanup has its own bounded recovery response. */
export class ProfileSwitchBudget {
  private readonly deadline = Date.now() + 60_000
  private readonly cancellation = new AbortController()
  private readonly pending = new Set<Promise<unknown>>()
  private readonly expiration: NodeJS.Timeout
  private committed = false
  private userCancelClosed = false
  private finished = false
  private quitPhase: 'none' | 'requested' | 'abandoned' = 'none'
  private readonly onCallerAbort = (): void => {
    this.cancel()
  }
  readonly progress: OrcaProfileSwitchProgress

  constructor(
    readonly profileId: string,
    name: string,
    private readonly caller?: AbortSignal,
    operationId?: string,
    private readonly quitPersistence?: ProfileSwitchQuitPersistence
  ) {
    this.progress = {
      requestId: randomUUID(),
      operationId,
      profileId,
      name,
      phase: 'saving',
      canCancel: true,
      startedAt: Date.now()
    }
    active = {
      progress: this.progress,
      cancel: () => this.cancel(),
      quit: () => this.stopForQuit(),
      abandon: () => this.abandonForQuit()
    }
    this.expiration = setTimeout(
      () => this.stopForward(new Error('orca_profile_persistence_timeout')),
      Math.max(0, this.deadline - Date.now())
    )
    this.expiration.unref()
    caller?.addEventListener('abort', this.onCallerAbort, { once: true })
    if (caller?.aborted) {
      this.cancel()
    }
    this.publish()
  }

  get quitting(): boolean {
    return this.quitPhase !== 'none'
  }

  get quitAbandoned(): boolean {
    return this.quitPhase === 'abandoned'
  }

  stopForQuit(): void {
    if (this.quitting) {
      return
    }
    this.quitPhase = 'requested'
    this.quitPersistence?.request()
    this.stopForward(new Error('orca_profile_switch_quitting'))
  }

  abandonForQuit(): void {
    this.stopForQuit()
    if (this.quitAbandoned) {
      return
    }
    this.quitPhase = 'abandoned'
    this.quitPersistence?.abandon()
  }

  cancel(): boolean {
    if (this.committed || this.userCancelClosed || this.cancellation.signal.aborted) {
      return false
    }
    this.stopForward(new Error('orca_profile_switch_canceled'))
    return true
  }

  stopForward(reason: unknown): void {
    if (this.cancellation.signal.aborted) {
      return
    }
    this.progress.canCancel = false
    if (!this.committed) {
      this.progress.phase =
        reason instanceof Error && reason.message === 'orca_profile_switch_canceled'
          ? 'canceling'
          : 'restoring'
    }
    this.cancellation.abort(reason)
    this.publish()
  }

  phase(phase: OrcaProfileSwitchProgress['phase']): void {
    if (this.cancellation.signal.aborted) {
      return
    }
    this.progress.phase = phase
    this.publish()
  }

  checkpoint(): void {
    if (Date.now() >= this.deadline) {
      this.stopForward(new Error('orca_profile_persistence_timeout'))
    }
    this.cancellation.signal.throwIfAborted()
  }

  /** Check and close the user-cancel gate without yielding before destructive guest retirement. */
  closeUserCancelBeforeBrowserTeardown(): void {
    this.checkpoint()
    this.userCancelClosed = true
    this.progress.canCancel = false
    this.progress.phase = 'browser-retiring'
    this.publish()
  }

  commit(): void {
    this.committed = true
    this.progress.canCancel = false
    this.progress.phase = 'opening'
    this.publish()
  }

  async run<T>(
    operation: (signal: AbortSignal) => Promise<T>,
    capture?: (value: T) => void
  ): Promise<T> {
    this.checkpoint()
    const work = Promise.resolve()
      .then(() => {
        this.checkpoint()
        return operation(this.cancellation.signal)
      })
      .then((value) => {
        // Capture before the completion-edge checkpoint; a fulfilled handle is never abandoned.
        capture?.(value)
        return value
      })
    this.pending.add(work)
    void work.then(
      () => this.pending.delete(work),
      () => this.pending.delete(work)
    )
    const interrupted = Promise.withResolvers<never>()
    const onAbort = (): void => interrupted.reject(this.cancellation.signal.reason)
    this.cancellation.signal.addEventListener('abort', onAbort, { once: true })
    if (this.cancellation.signal.aborted) {
      onAbort()
    }
    try {
      const value = await Promise.race([work, interrupted.promise])
      this.checkpoint()
      return value
    } finally {
      this.cancellation.signal.removeEventListener('abort', onAbort)
    }
  }

  async settle(): Promise<void> {
    while (this.pending.size) {
      await Promise.allSettled(this.pending)
    }
  }

  async completeCleanup(work: Promise<void>, onUnsettled: () => void): Promise<void> {
    ;(cleanupOwners ??= new Set()).add(this)
    const grace = setTimeout(onUnsettled, 30_000)
    grace.unref()
    try {
      // Never race away cleanup: its caller retains the exclusive chain after the recovery response.
      await work
    } finally {
      clearTimeout(grace)
      cleanupOwners?.delete(this)
    }
  }

  recovery(): void {
    this.progress.canCancel = false
    this.progress.phase = 'recovery'
    this.publish()
  }

  finish(): void {
    if (this.finished) {
      return
    }
    this.finished = true
    clearTimeout(this.expiration)
    this.caller?.removeEventListener('abort', this.onCallerAbort)
    if (active?.progress === this.progress) {
      active = undefined
    }
    this.publish()
  }

  private publish(): void {
    if (this.quitting) {
      return
    }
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
