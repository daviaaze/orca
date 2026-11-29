import { describe, expect, it } from 'vitest'
import type { BrowserClientHostLeaseAuthority } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { PairedRuntimeBrowserClientHostRegistry } from './paired-runtime-browser-client-host-registry'

const authority: BrowserClientHostLeaseAuthority = {
  authorityRuntimeId: 'runtime-b',
  authorityEpoch: 'epoch-b',
  browserHostClientId: 'client-a',
  browserHostGeneration: 1,
  pageCommandProtocolVersion: 1
}

describe('PairedRuntimeBrowserClientHostRegistry', () => {
  it('keeps a failed authority replacement fenced when its native cleanup rejects', async () => {
    let failCleanup = (_error: Error): void => {}
    const cleanup = new Promise<void>((_resolve, reject) => {
      failCleanup = reject
    })
    const started: string[] = []
    const registry = new PairedRuntimeBrowserClientHostRegistry({
      createComposition: (input) => {
        started.push(input.authorityRuntimeId)
        const first = started.length === 1
        return {
          start: async () => authority,
          replaceAuthority: async () => {
            throw new Error('replacement attach failed')
          },
          retirePage: async () => true,
          hostsPage: () => false,
          close: async () => !first,
          whenClosed: () => (first ? cleanup : Promise.resolve())
        }
      }
    })
    const start = (authorityRuntimeId: string) =>
      registry.start({ environmentId: 'environment-a', pairingRevision: 1, authorityRuntimeId })

    await start('runtime-a')
    await expect(start('runtime-b')).rejects.toThrow('replacement attach failed')
    await expect(start('runtime-b')).rejects.toThrow(
      'paired_runtime_browser_client_host_cleanup_pending'
    )

    failCleanup(new Error('browser_client_page_renderer_request_timeout'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    await expect(start('runtime-b')).rejects.toThrow(
      'paired_runtime_browser_client_host_cleanup_pending'
    )
    expect(started).toEqual(['runtime-a'])
  })

  it('joins deferred host teardown before allowing a new profile to reuse an environment', async () => {
    const released = Promise.withResolvers<void>()
    let created = 0
    const registry = new PairedRuntimeBrowserClientHostRegistry({
      createComposition: (input) => {
        const first = created++ === 0
        return {
          start: async () => ({ ...authority, authorityRuntimeId: input.authorityRuntimeId }),
          replaceAuthority: async () => authority,
          retirePage: async () => true,
          hostsPage: () => false,
          close: async () => !first,
          whenClosed: () => (first ? released.promise : Promise.resolve())
        }
      }
    })
    await registry.start({ environmentId: 'shared', pairingRevision: 1, authorityRuntimeId: 'A' })
    let drained = false
    const suspension = registry.suspendAll().then(() => {
      drained = true
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(drained).toBe(false)
    released.resolve()
    await suspension
    const inB = await registry.start({
      environmentId: 'shared',
      pairingRevision: 1,
      authorityRuntimeId: 'B'
    })
    expect(inB.authorityRuntimeId).toBe('B')
    await registry.suspendAll()
    const inA = await registry.start({
      environmentId: 'shared',
      pairingRevision: 1,
      authorityRuntimeId: 'A'
    })
    expect(inA.authorityRuntimeId).toBe('A')
    await registry.close()
  })

  it('restores only the latest successfully admitted authority, not a failed host start', async () => {
    const registry = new PairedRuntimeBrowserClientHostRegistry({
      createComposition: (input) => ({
        start: async () => {
          if (input.environmentId === 'unavailable') {
            throw new Error('remote connection unavailable')
          }
          return { ...authority, authorityRuntimeId: input.authorityRuntimeId }
        },
        replaceAuthority: async (next) => ({
          ...authority,
          authorityRuntimeId: next.authorityRuntimeId
        }),
        retirePage: async () => true,
        hostsPage: () => false,
        close: async () => true,
        whenClosed: async () => {}
      })
    })
    await expect(
      registry.start({ environmentId: 'unavailable', pairingRevision: 1, authorityRuntimeId: 'X' })
    ).rejects.toThrow('remote connection unavailable')
    await registry.start({ environmentId: 'live', pairingRevision: 1, authorityRuntimeId: 'A' })
    const latest = registry.start({
      environmentId: 'live',
      pairingRevision: 1,
      authorityRuntimeId: 'A-new'
    })
    const suspension = registry.suspendAll()
    await latest
    expect(await suspension).toEqual([
      { environmentId: 'live', pairingRevision: 1, authorityRuntimeId: 'A-new' }
    ])
    await registry.close()
  })

  it('recognizes a close error as safely retired only after native cleanup confirms it', async () => {
    const cleanup = Promise.withResolvers<void>()
    const registry = new PairedRuntimeBrowserClientHostRegistry({
      createComposition: () => ({
        start: async () => authority,
        replaceAuthority: async () => authority,
        retirePage: async () => true,
        hostsPage: () => false,
        close: async () => {
          throw new Error('transport close failed')
        },
        whenClosed: () => cleanup.promise
      })
    })
    const input = { environmentId: 'live', pairingRevision: 1, authorityRuntimeId: 'A' }
    await registry.start(input)
    const suspension = registry.suspendAll()
    cleanup.resolve()
    expect(await suspension).toEqual([input])
    await registry.close()
  })
})
