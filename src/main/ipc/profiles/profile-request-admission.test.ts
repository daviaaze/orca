// @orca-isolated-worker -- Store installs profile-global pane persistence listeners.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createProfileContext } from '../../orca-profiles/profile-context'
import { createProfileStateStore } from '../../persistence/profile-state/startup/profile-state-store-factory'
import type { Store } from '../../persistence/loading-store/store'
import { ProfileRequestAdmission } from './profile-request-admission'

const directories: string[] = []
const stores: Store[] = []
afterEach(async () => {
  for (const store of stores.splice(0)) {
    await store.freezeWritesAsync()
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function profile(profileId: string) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-request-owner-'))
  directories.push(directory)
  const options = {
    userDataPath: directory,
    dataFile: join(directory, 'orca-data.json'),
    databaseFile: join(directory, 'profile-state.db'),
    profileId
  }
  const { store } = createProfileStateStore(options)
  stores.push(store)
  return { store, options, context: createProfileContext(profileId, store) }
}

it('rejects missing, foreign and retired document owners, including A to B to A, before persisting', async () => {
  const a = profile('a')
  const b = profile('b')
  const first = new ProfileRequestAdmission(a.context)
  const owner = first.enroll(1)
  await first.run(1, owner, ({ store }) => store.updateUI({ activeView: 'settings' }))
  const nextDocument = first.enroll(1)
  const incoming = new ProfileRequestAdmission(b.context)
  incoming.enroll(1)
  const returning = new ProfileRequestAdmission(createProfileContext('a', a.store))
  returning.enroll(1)
  for (const admission of [first, incoming, returning]) {
    await expect(
      admission.run(1, owner, ({ store }) => store.updateUI({ activeView: 'terminal' }))
    ).rejects.toThrow('stale_profile_document')
  }
  await expect(
    first.run(1, undefined, ({ store }) => store.updateUI({ activeView: 'terminal' }))
  ).rejects.toThrow('stale_profile_document')
  await expect(
    first.run(2, nextDocument, ({ store }) => store.updateUI({ activeView: 'terminal' }))
  ).rejects.toThrow('stale_profile_document')
  await a.store.flushPendingOrThrowAsync()
  await a.store.freezeWritesAsync()
  const reopened = createProfileStateStore(a.options).store
  stores.push(reopened)
  expect(reopened.getUI().activeView).toBe('settings')
  expect(b.store.getUI().activeView).not.toBe('settings')
})

it('joins accepted work against its concrete store and refuses a retired response', async () => {
  const a = profile('a')
  const admission = new ProfileRequestAdmission(a.context)
  const owner = admission.enroll(1)
  const release = Promise.withResolvers<void>()
  const accepted = admission.run(1, owner, async ({ store }) => {
    await release.promise
    store.updateUI({ activeView: 'settings' })
    await store.flushPendingOrThrowAsync()
  })
  admission.retire(1)
  let joined = false
  const drain = admission.join().then(() => {
    joined = true
  })
  await Promise.resolve()
  expect(joined).toBe(false)
  const firstHold = admission.hold()
  const secondHold = admission.hold()
  firstHold()
  const current = admission.enroll(2)
  await expect(admission.run(2, current, () => {})).rejects.toThrow('profile_requests_held')
  secondHold()
  release.resolve()
  await expect(accepted).rejects.toThrow('stale_profile_document')
  await drain
  await a.store.freezeWritesAsync()
  const reopened = createProfileStateStore(a.options).store
  stores.push(reopened)
  expect(reopened.getUI().activeView).toBe('settings')
})
