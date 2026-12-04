import { profileStateWriterFailureOutcome } from '../../profile-state/writer/profile-state-writer-errors'
import type { ProfileStateMaintenance } from './profile-state-authority'
import type { StoreDomains } from '../store-domain-composition'
import type { StoreRuntimeState } from '../store-runtime-state'
import { drainProfileStateOperations } from './profile-state-flush-lifetime'
import { flushCurrentStateAsync } from './write-flush-barriers'
import { scheduleFullProfileSave } from './write-scheduling'
import {
  persistGithubCache,
  suspendGithubCachePersistence
} from '../github-cache/github-cache-persistence'

export type ProfileStateMaintenanceOptions = {
  signal?: AbortSignal
  /** Recovery may need to preserve a database whose current state cannot be flushed. */
  flush?: boolean
}

export type ProfilePersistenceDisposition = 'writable' | 'held' | 'indeterminate' | 'finalized'
let dispositions: WeakMap<StoreRuntimeState, ProfilePersistenceDisposition> | undefined
let terminalMaintenanceOwners: WeakSet<StoreRuntimeState> | undefined

/** Stops a switch's late maintenance resumption without closing its still-owned authority. */
export function sealProfileStateMaintenanceForQuit(runtime: StoreRuntimeState): void {
  ;(terminalMaintenanceOwners ??= new WeakSet()).add(runtime)
}

function markDisposition(
  runtime: StoreRuntimeState,
  disposition: ProfilePersistenceDisposition
): void {
  ;(dispositions ??= new WeakMap()).set(runtime, disposition)
}

/** A resumption is positive proof only after every owner-side resumption step completed. */
export function getProfileStateMaintenanceDisposition(
  runtime: StoreRuntimeState
): ProfilePersistenceDisposition {
  if (runtime.quitFlushStarted || terminalMaintenanceOwners?.has(runtime)) {
    return 'finalized'
  }
  const disposition = dispositions?.get(runtime)
  if (disposition === 'indeterminate') {
    return disposition
  }
  if (runtime.writesFrozen || runtime.profileMaintenancePending) {
    return 'held'
  }
  return disposition ?? 'writable'
}

export function freezeProfileStateWrites(runtime: StoreRuntimeState): void {
  if (runtime.profileStateAuthority?.asynchronous) {
    throw new Error('Live profile persistence requires an awaited close')
  }
  runtime.writesFrozen = true
  if (runtime.writeTimer) {
    clearTimeout(runtime.writeTimer)
    runtime.writeTimer = null
  }
  suspendGithubCachePersistence(runtime)
  runtime.profileStateAuthority?.close?.()
}

export async function freezeProfileStateWritesAsync(runtime: StoreRuntimeState): Promise<void> {
  runtime.quitFlushStarted = true
  if (runtime.writeTimer) {
    clearTimeout(runtime.writeTimer)
    runtime.writeTimer = null
  }
  suspendGithubCachePersistence(runtime)
  try {
    await drainProfileStateOperations([
      runtime.pendingProfileMaintenance,
      runtime.activeViewPreference.flushAsync(),
      drainProfileFileWork(runtime)
    ])
  } finally {
    runtime.writesFrozen = true
    await runtime.profileStateAuthority?.close?.()
  }
}

/** Fence admission synchronously; only maintenance of unchanged state may resume. */
export function beginProfileStateMaintenance(
  runtime: StoreRuntimeState,
  domains: StoreDomains,
  options: ProfileStateMaintenanceOptions = {}
): Promise<ProfileStateMaintenance> {
  if (
    runtime.profileMaintenancePending ||
    runtime.quitFlushStarted ||
    runtime.writesFrozen ||
    terminalMaintenanceOwners?.has(runtime)
  ) {
    return Promise.reject(new Error('Profile persistence is already stopped for maintenance'))
  }
  markDisposition(runtime, 'held')
  runtime.profileMaintenancePending = true
  if (runtime.writeTimer) {
    clearTimeout(runtime.writeTimer)
    runtime.writeTimer = null
  }
  suspendGithubCachePersistence(runtime)
  const resumePreference = runtime.activeViewPreference.pauseForMaintenance()
  const resumeScheduling = () => {
    if (runtime.quitFlushStarted || terminalMaintenanceOwners?.has(runtime)) {
      throw new Error('Profile persistence cannot resume after finalization')
    }
    markDisposition(runtime, 'indeterminate')
    runtime.writesFrozen = false
    runtime.profileMaintenancePending = false
    runtime.pendingProfileMaintenance = null
    try {
      resumePreference()
      scheduleFullProfileSave(domains.scheduling)
      // Updates admitted while paused (or a retry it skipped) resume their routine save.
      persistGithubCache(runtime, 'routine')
    } catch (error) {
      runtime.writesFrozen = true
      runtime.profileMaintenancePending = true
      throw error
    }
    markDisposition(runtime, 'writable')
  }
  const paused = pauseProfileState(runtime, domains, options).then((authority) => {
    let consumed = false
    return {
      resume: async () => {
        if (
          consumed ||
          runtime.quitFlushStarted ||
          terminalMaintenanceOwners?.has(runtime) ||
          !runtime.profileMaintenancePending
        ) {
          throw new Error('Profile persistence cannot resume after finalization')
        }
        consumed = true
        markDisposition(runtime, 'indeterminate')
        await authority.resume()
        if (runtime.quitFlushStarted || terminalMaintenanceOwners?.has(runtime)) {
          await runtime.profileStateAuthority?.close?.()
          throw new Error('Profile persistence finalized during maintenance admission')
        }
        resumeScheduling()
      }
    }
  })
  const recoverable = paused.catch(async (error: unknown) => {
    let restored = false
    if (await canResumeFailedMaintenance(runtime, options, error)) {
      try {
        resumeScheduling()
        restored = true
      } catch (resumeError) {
        console.error('[profile-maintenance] Resumption did not complete:', resumeError)
      }
    }
    if (!restored) {
      markDisposition(runtime, 'indeterminate')
      runtime.writesFrozen = true
      try {
        await runtime.profileStateAuthority?.close?.()
      } catch (closeError) {
        console.error('[profile-maintenance] Failed authority close:', closeError)
      }
    }
    throw error
  })
  runtime.pendingProfileMaintenance = recoverable.then(() => {})
  void runtime.pendingProfileMaintenance.catch(() => {})
  return recoverable
}

async function canResumeFailedMaintenance(
  runtime: StoreRuntimeState,
  options: ProfileStateMaintenanceOptions,
  error: unknown
): Promise<boolean> {
  try {
    if (runtime.quitFlushStarted || terminalMaintenanceOwners?.has(runtime)) {
      return false
    }
    await drainProfileFileWork(runtime)
    if (
      runtime.quitFlushStarted ||
      terminalMaintenanceOwners?.has(runtime) ||
      options.flush === false ||
      runtime.writesFrozen ||
      profileStateWriterFailureOutcome(error) === 'indeterminate'
    ) {
      return false
    }
    const authority = runtime.profileStateAuthority
    if (authority?.asynchronous) {
      authority.assertWritable()
    }
    const maintenance = authority?.pauseForMaintenance
      ? await authority.pauseForMaintenance()
      : undefined
    if (runtime.quitFlushStarted || terminalMaintenanceOwners?.has(runtime)) {
      return false
    }
    await (maintenance ? maintenance.resume() : authority?.assertCurrentRevision?.())
    return !runtime.quitFlushStarted && !terminalMaintenanceOwners?.has(runtime)
  } catch {
    return false
  }
}

async function pauseProfileState(
  runtime: StoreRuntimeState,
  domains: StoreDomains,
  { signal, flush = true }: ProfileStateMaintenanceOptions
): Promise<ProfileStateMaintenance> {
  const authority = runtime.profileStateAuthority
  signal?.throwIfAborted()
  await drainProfileFileWork(runtime)
  signal?.throwIfAborted()
  if (flush) {
    // Cancel between commands so dispatched commits retain known outcomes.
    await flushCurrentStateAsync(domains.flushBarriers, {
      requireInitialGenerationDurable: true,
      fullCheckpoint: true
    })
    signal?.throwIfAborted()
  }
  signal?.throwIfAborted()
  runtime.writesFrozen = true
  if (!flush) {
    await authority?.close?.()
    return {
      resume: async () => {
        throw new Error('Recovery maintenance requires reloading the profile')
      }
    }
  }
  if (authority?.pauseForMaintenance) {
    return authority.pauseForMaintenance()
  }
  await authority?.close?.()
  throw new Error('Profile authority cannot safely resume from maintenance')
}

async function drainProfileFileWork(runtime: StoreRuntimeState): Promise<void> {
  await drainProfileStateOperations([
    ...runtime.pendingProfileFlushes,
    runtime.staleProfileStateTempCleanup,
    runtime.pendingWrite,
    runtime.pendingSnapshotFileWork,
    runtime.staleGithubCacheTempCleanup,
    runtime.activeViewPreference.waitForPendingWrite(),
    runtime.profileStateAuthority?.drainBackups?.(
      runtime.profileMaintenancePending || runtime.quitFlushStarted
    )
  ])
}
