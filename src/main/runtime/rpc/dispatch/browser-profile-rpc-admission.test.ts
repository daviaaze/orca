import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod, defineStreamingMethod, type RpcResponse } from '../core'
import { RpcDispatcher } from '../dispatcher'
import {
  browserProfileOwnerId,
  pauseBrowserProfileOperations,
  publishBrowserProfileAdmission
} from '../../../browser/sessions/browser-profile-admission'

it('joins a browser request waiting for lazy loading before permitting ownership publication', async () => {
  const release = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const writes: (string | null)[] = []
  const method = defineMethod({
    name: 'browser.profileCutoverProbe',
    permission: 'host-admin',
    params: null,
    handler: () => {
      const owner = browserProfileOwnerId()
      writes.push(owner)
      return owner
    }
  })
  const dispatcher = new RpcDispatcher({
    runtime: new OrcaRuntimeService(null),
    methods: [],
    lazyGroups: [
      {
        matches: (name) => name === method.name,
        load: async () => {
          entered.resolve()
          await release.promise
          return [method]
        }
      }
    ]
  })
  const request = { id: 'lazy-A', authToken: 'synthetic-local', method: method.name }
  publishBrowserProfileAdmission('rpc-A')
  const pending = dispatcher.dispatch(request, { caller: { kind: 'desktop' } })
  await entered.promise
  const fence = pauseBrowserProfileOperations()
  let drained = false
  const draining = fence.drain().then(() => {
    drained = true
  })
  try {
    await Promise.resolve()
    await Promise.resolve()
    expect(drained).toBe(false)
    release.resolve()
    expect((await pending).ok).toBe(false)
    await draining
    publishBrowserProfileAdmission('rpc-B')
    fence.resume()
    expect(await dispatcher.dispatch(request, { caller: { kind: 'desktop' } })).toMatchObject({
      ok: true,
      result: 'rpc-B'
    })
    expect(writes).toEqual(['rpc-B'])
  } finally {
    release.resolve()
    await pending
    await draining
    fence.resume()
  }
})

it('fences native browser network streams without disabling an unrelated RPC', async () => {
  const writes: string[] = []
  const dispatcher = new RpcDispatcher({
    runtime: new OrcaRuntimeService(null),
    methods: [
      defineStreamingMethod({
        name: 'network.browserTunnel',
        permission: 'host-admin',
        params: null,
        handler: async () => {
          writes.push('native browser network opened')
        }
      }),
      defineMethod({
        name: 'settings.profileCutoverProbe',
        permission: 'host-admin',
        params: null,
        handler: () => 'settings usable'
      })
    ]
  })
  const fence = pauseBrowserProfileOperations()
  try {
    const replies: RpcResponse[] = []
    await dispatcher.dispatchStreamingObjects(
      { id: 'network-A', authToken: 'synthetic-local', method: 'network.browserTunnel' },
      (response) => replies.push(response),
      { caller: { kind: 'desktop' } }
    )
    expect(writes).toEqual([])
    expect(replies).toMatchObject([{ ok: false }])
    expect(
      await dispatcher.dispatch(
        { id: 'settings', authToken: 'synthetic-local', method: 'settings.profileCutoverProbe' },
        { caller: { kind: 'desktop' } }
      )
    ).toMatchObject({ ok: true, result: 'settings usable' })
  } finally {
    fence.resume()
  }
})
