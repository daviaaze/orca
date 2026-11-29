import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { Store } from './store'
import { closeTestStores, createSqliteTestStore } from '../persistence-test-harness'
import { makeSwappableStore, swapStore } from './store-swap'

const directory = mkdtempSync(join(tmpdir(), 'orca-store-observers-'))
afterEach(async () => {
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

it('invalidates state caches at cutover and observes only the new store afterward', () => {
  const a = createSqliteTestStore(Store, { dataFile: join(directory, 'a', 'orca-data.json') })
  const b = createSqliteTestStore(Store, { dataFile: join(directory, 'b', 'orca-data.json') })
  const live = makeSwappableStore(a)
  const seen: string[] = []
  let sessions = 0
  const unsubscribe = live.onStateWritten(() =>
    seen.push(live.getWorkspaceSession().activeRepoId ?? 'none')
  )
  const stopSessions = live.onWorkspaceSessionWritten(() => sessions++)
  a.patchWorkspaceSession({ activeRepoId: 'a' })
  b.patchWorkspaceSession({ activeRepoId: 'b' })
  swapStore(b)
  expect(seen).toEqual(['a', 'b'])
  a.patchWorkspaceSession({ activeRepoId: 'old' })
  b.patchWorkspaceSession({ activeRepoId: 'new' })
  expect(seen).toEqual(['a', 'b', 'new'])
  expect(sessions).toBe(2)
  unsubscribe()
  stopSessions()
  b.patchWorkspaceSession({ activeRepoId: 'unsubscribed' })
  expect(seen).toHaveLength(3)
})

it('keeps retained method identities stable while forwarding calls and subscriptions to the active store', () => {
  const a = createSqliteTestStore(Store, { dataFile: join(directory, 'a', 'orca-data.json') })
  const b = createSqliteTestStore(Store, { dataFile: join(directory, 'b', 'orca-data.json') })
  const live = makeSwappableStore(a)
  const read = live.getWorkspaceSession
  const patch = live.patchWorkspaceSession
  const subscribe = live.onStateWritten
  const seen: string[] = []
  const unsubscribe = subscribe(() => seen.push(read().activeRepoId ?? 'none'))
  patch({ activeRepoId: 'a' })
  b.patchWorkspaceSession({ activeRepoId: 'b' })
  swapStore(b)
  patch({ activeRepoId: 'only-b' })

  expect(live.getWorkspaceSession).toBe(read)
  expect(live.patchWorkspaceSession).toBe(patch)
  expect(live.onStateWritten).toBe(subscribe)
  expect(read().activeRepoId).toBe('only-b')
  expect(a.getWorkspaceSession().activeRepoId).toBe('a')
  expect(b.getWorkspaceSession().activeRepoId).toBe('only-b')
  expect(seen).toEqual(['a', 'b', 'only-b'])
  unsubscribe()
})

it('releases the initial profile store after cutover while the proxy and retained methods stay reachable', async () => {
  const gc = globalThis.gc
  if (!gc) {
    throw new Error('The profile-store retention test requires Node with --expose-gc')
  }
  const { live, read, initial } = await (async () => {
    const first = createSqliteTestStore(Store, { dataFile: join(directory, 'a', 'orca-data.json') })
    const next = createSqliteTestStore(Store, { dataFile: join(directory, 'b', 'orca-data.json') })
    next.patchWorkspaceSession({ activeRepoId: 'b' })
    const live = makeSwappableStore(first)
    const read = live.getWorkspaceSession
    const initial = new WeakRef(first)
    swapStore(next)
    await closeTestStores()
    return { live, read, initial }
  })()

  // WeakRef keeps its creation job's referent alive until the next task.
  await setImmediate()
  gc()

  expect(initial.deref()).toBeUndefined()
  expect(live.getWorkspaceSession().activeRepoId).toBe('b')
  expect(read().activeRepoId).toBe('b')
})
