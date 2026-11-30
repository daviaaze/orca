import { randomUUID } from 'node:crypto'
import type { ProfileContext } from '../../orca-profiles/profile-context'
import type { ProfileContextOwner } from '../../../shared/orca-profiles/profile-context-owner'
export class ProfileRequestAdmission {
  private readonly documents = new Map<number, ProfileContextOwner>()
  private readonly pending = new Map<Promise<unknown>, number>()
  private readonly holds = new Set<symbol>()

  constructor(readonly context: ProfileContext) {}

  enroll(key: number): ProfileContextOwner {
    const owner = Object.freeze({
      profileId: this.context.profileId,
      generation: this.context.generation,
      documentId: randomUUID()
    })
    this.documents.set(key, owner)
    return owner
  }

  retire(key: number): void {
    this.documents.delete(key)
  }

  capture(key: number, owner: ProfileContextOwner | undefined): ProfileContext {
    const current = this.documents.get(key)
    if (
      !current ||
      !owner ||
      this.context.signal.aborted ||
      current.documentId !== owner.documentId ||
      current.generation !== owner.generation ||
      current.profileId !== owner.profileId
    ) {
      throw new Error('stale_profile_document')
    }
    return this.context
  }

  async run<T>(
    key: number,
    owner: ProfileContextOwner | undefined,
    operation: (context: ProfileContext) => T | Promise<T>
  ): Promise<T> {
    const context = this.capture(key, owner)
    if (this.holds.size > 0) {
      throw new Error('profile_requests_held')
    }
    const work = Promise.resolve(operation(context))
    this.pending.set(work, key)
    try {
      const result = await work
      this.capture(key, owner)
      return result
    } finally {
      this.pending.delete(work)
    }
  }

  hold(): () => void {
    const hold = Symbol()
    this.holds.add(hold)
    return () => {
      this.holds.delete(hold)
    }
  }

  async join(key?: number): Promise<void> {
    for (;;) {
      const pending = [...this.pending]
        .filter(([, document]) => key === undefined || document === key)
        .map(([work]) => work)
      if (pending.length === 0) {
        return
      }
      await Promise.allSettled(pending)
    }
  }
}
