import type { BrowserClientHostLeaseAuthority } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'

export type PairedRuntimeBrowserClientHostStart = {
  environmentId: string
  pairingRevision: number
  authorityRuntimeId: string
}

type RegisteredBrowserClientHost<Start> = {
  start(): Promise<BrowserClientHostLeaseAuthority>
  replaceAuthority(input: Start): Promise<BrowserClientHostLeaseAuthority>
  retirePage(browserPageId: string, pageHostGeneration: number): Promise<boolean>
  hostsPage(browserPageId: string): boolean
  close(error?: Error): Promise<boolean>
  whenClosed(): Promise<void>
}

type PairedRuntimeBrowserClientHostRegistryOptions<
  Start extends PairedRuntimeBrowserClientHostStart
> = {
  createComposition(input: Start): RegisteredBrowserClientHost<Start>
}

type EnvironmentHostRecord<Start> = {
  pairingRevision: number
  authorityRuntimeId: string
  composition: RegisteredBrowserClientHost<Start>
  authority: Promise<BrowserClientHostLeaseAuthority>
  cleanupPending: boolean
  input: Start | null
  lease: BrowserClientHostLeaseAuthority | null
}

export class PairedRuntimeBrowserClientHostRegistry<
  Start extends PairedRuntimeBrowserClientHostStart = PairedRuntimeBrowserClientHostStart
> {
  private readonly hosts = new Map<string, EnvironmentHostRecord<Start>>()
  private readonly operations = new Map<string, Promise<void>>()
  private readonly uncertainCreations = new Set<string>()
  private closePromise: Promise<void> | null = null
  private closed = false

  constructor(private readonly options: PairedRuntimeBrowserClientHostRegistryOptions<Start>) {}

  start(input: Start): Promise<BrowserClientHostLeaseAuthority> {
    if (this.closed) {
      return Promise.reject(new Error('paired_runtime_browser_client_host_registry_closed'))
    }
    return this.enqueue(input.environmentId, async () => {
      if (this.closed) {
        throw new Error('paired_runtime_browser_client_host_registry_closed')
      }
      if (this.uncertainCreations.has(input.environmentId)) {
        throw new Error('paired_runtime_browser_client_host_cleanup_unconfirmed')
      }
      const existing = this.hosts.get(input.environmentId)
      if (existing?.cleanupPending) {
        throw new Error('paired_runtime_browser_client_host_cleanup_pending')
      }
      if (
        existing?.pairingRevision === input.pairingRevision &&
        existing.authorityRuntimeId === input.authorityRuntimeId
      ) {
        return existing.authority
      }
      if (existing?.pairingRevision === input.pairingRevision) {
        existing.authorityRuntimeId = input.authorityRuntimeId
        existing.lease = null
        existing.authority = Promise.resolve().then(() =>
          existing.composition.replaceAuthority(input)
        )
        try {
          const lease = await existing.authority
          existing.input = input
          existing.lease = lease
          return lease
        } catch (error) {
          await this.cleanupFailedStart(input.environmentId, existing, error)
          throw error
        }
      }
      if (existing) {
        let settled = false
        try {
          settled = await existing.composition.close(
            new Error('Browser client host environment authority was replaced')
          )
        } catch (error) {
          this.retainCleanupTombstone(input.environmentId, existing)
          throw error
        }
        if (!settled) {
          this.retainCleanupTombstone(input.environmentId, existing)
          throw new Error('paired_runtime_browser_client_host_cleanup_pending')
        }
        this.hosts.delete(input.environmentId)
      }
      this.uncertainCreations.add(input.environmentId)
      const composition = this.options.createComposition(input)
      this.uncertainCreations.delete(input.environmentId)
      const authority = Promise.resolve().then(() => composition.start())
      const record: EnvironmentHostRecord<Start> = {
        pairingRevision: input.pairingRevision,
        authorityRuntimeId: input.authorityRuntimeId,
        composition,
        authority,
        cleanupPending: false,
        input: null,
        lease: null
      }
      this.hosts.set(input.environmentId, record)
      try {
        const lease = await authority
        record.input = input
        record.lease = lease
        return lease
      } catch (error) {
        await this.cleanupFailedStart(input.environmentId, record, error)
        throw error
      }
    })
  }

  ownsAuthority(environmentId: string, lease: BrowserClientHostLeaseAuthority): boolean {
    const record = this.hosts.get(environmentId)
    return record !== undefined && !record.cleanupPending && record.lease === lease
  }

  isEnvironmentRetired(environmentId: string): boolean {
    return !this.hosts.has(environmentId) && !this.uncertainCreations.has(environmentId)
  }

  hostsPage(environmentId: string, browserPageId: string): boolean {
    const record = this.hosts.get(environmentId)
    return (
      record !== undefined && !record.cleanupPending && record.composition.hostsPage(browserPageId)
    )
  }

  retirePage(
    environmentId: string,
    browserPageId: string,
    pageHostGeneration: number
  ): Promise<boolean> {
    return this.enqueue(environmentId, async () => {
      const record = this.hosts.get(environmentId)
      if (!record) {
        return false
      }
      await record.authority
      return record.composition.retirePage(browserPageId, pageHostGeneration)
    })
  }

  closeEnvironment(environmentId: string, error?: Error): Promise<boolean> {
    return this.enqueue(environmentId, () => this.closeEnvironmentRecord(environmentId, error))
  }

  /** Waits for deferred page teardown before callers clear partition storage. */
  async retireEnvironment(environmentId: string, error?: Error): Promise<boolean> {
    const pendingCleanup: Promise<void>[] = []
    try {
      return await this.enqueue(environmentId, async () => {
        const record = this.hosts.get(environmentId)
        try {
          const settled = await this.closeEnvironmentRecord(environmentId, error)
          if (!settled && record) {
            pendingCleanup.push(record.composition.whenClosed())
          }
          return settled
        } catch (closeError) {
          if (record) {
            pendingCleanup.push(record.composition.whenClosed())
          }
          throw closeError
        }
      })
    } finally {
      await Promise.all(pendingCleanup)
    }
  }

  /** Reusable teardown, unlike process shutdown; deferred handlers and executors must finish. */
  async suspendAll(): Promise<Start[]> {
    const environmentIds = new Set([
      ...this.hosts.keys(),
      ...this.operations.keys(),
      ...this.uncertainCreations
    ])
    const results = await Promise.allSettled(
      [...environmentIds].map((environmentId) =>
        this.enqueue(environmentId, async () => {
          if (this.uncertainCreations.has(environmentId)) {
            throw new Error('paired_runtime_browser_client_host_cleanup_unconfirmed')
          }
          const record = this.hosts.get(environmentId)
          if (!record) {
            return null
          }
          const input = record.cleanupPending ? null : record.input
          try {
            await this.closeEnvironmentRecord(environmentId)
          } catch (error) {
            // A transport error alone is not retirement proof; native cleanup below must confirm it.
            console.warn('[browser-client-host] Close failed; joining native cleanup:', error)
          }
          await record.composition.whenClosed()
          if (this.hosts.get(environmentId) === record) {
            this.hosts.delete(environmentId)
          }
          return input
        })
      )
    )
    const failures = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    )
    if (failures.length) {
      throw new AggregateError(failures, 'Browser client host profile drain failed')
    }
    return results.flatMap((result) =>
      result.status === 'fulfilled' && result.value ? [result.value] : []
    )
  }

  private async closeEnvironmentRecord(environmentId: string, error?: Error): Promise<boolean> {
    const record = this.hosts.get(environmentId)
    if (!record) {
      return false
    }
    let settled = false
    try {
      settled = await record.composition.close(error)
    } catch (closeError) {
      this.retainCleanupTombstone(environmentId, record)
      throw closeError
    }
    if (settled && this.hosts.get(environmentId) === record) {
      this.hosts.delete(environmentId)
    } else if (!settled) {
      this.retainCleanupTombstone(environmentId, record)
    }
    return settled
  }

  close(): Promise<void> {
    this.closed = true
    this.closePromise ??= this.closeAllEnvironments()
    return this.closePromise
  }

  private enqueue<T>(environmentId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.operations.get(environmentId) ?? Promise.resolve()
    const result = previous.then(operation, operation)
    const tracked = result.then(
      () => undefined,
      () => undefined
    )
    this.operations.set(environmentId, tracked)
    void tracked.finally(() => {
      if (this.operations.get(environmentId) === tracked) {
        this.operations.delete(environmentId)
      }
    })
    return result
  }

  private async closeAllEnvironments(): Promise<void> {
    const environmentIds = new Set([...this.hosts.keys(), ...this.operations.keys()])
    const results = await Promise.allSettled(
      [...environmentIds].map((environmentId) =>
        this.closeEnvironment(environmentId, new Error('Browser client host registry is closed'))
      )
    )
    const failures = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    )
    if (failures.length > 0) {
      throw new AggregateError(failures, 'Browser client host registry cleanup failed')
    }
  }

  private async cleanupFailedStart(
    environmentId: string,
    record: EnvironmentHostRecord<Start>,
    error: unknown
  ): Promise<void> {
    const cleanupSettled = await record.composition.close(asError(error)).catch(() => false)
    if (cleanupSettled && this.hosts.get(environmentId) === record) {
      this.hosts.delete(environmentId)
    } else {
      this.retainCleanupTombstone(environmentId, record)
    }
  }

  private retainCleanupTombstone(
    environmentId: string,
    record: EnvironmentHostRecord<Start>
  ): void {
    if (record.cleanupPending) {
      return
    }
    record.cleanupPending = true
    void record.composition.whenClosed().then(
      () =>
        this.enqueue(environmentId, async () => {
          if (this.hosts.get(environmentId) === record) {
            this.hosts.delete(environmentId)
          }
        }),
      () => {
        // A rejected cleanup cannot prove that an old authority has released its resources.
      }
    )
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}
