import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { session, type Cookie } from 'electron'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'
import { setSecretStore } from '../../../../shared/secure-storage/secret-store'
import type * as ClearStore from '../browser-cookie-clear-store'
import type * as Trackers from './browser-session-cookie-tracker'
import { fakeSession, sessionCookie } from './testing/fake-cookie-session.test-fixture'

const sessions = new Map<string, ReturnType<typeof fakeSession>>()
const publication = vi.hoisted(
  (): {
    path: string | null
    entered: (() => void) | null
    wait: Promise<void> | null
    failedRemovals: number
    failedRenames: number
  } => ({ path: null, entered: null, wait: null, failedRemovals: 0, failedRenames: 0 })
)
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  session: { fromPartition: (partition: string) => sessions.get(partition) }
}))
vi.mock('../../sessions/profiles/browser-session-registry', () => ({ browserSessionRegistry: {} }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    rm: async (...args: Parameters<typeof actual.rm>) => {
      const path = String(args[0])
      if (
        path.includes('/browser-session-cookies/') &&
        path.endsWith('.json') &&
        publication.failedRemovals > 0
      ) {
        publication.failedRemovals--
        throw Object.assign(new Error('EBUSY: snapshot is locked'), { code: 'EBUSY' })
      }
      return actual.rm(...args)
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      if (args[1] === publication.path && publication.failedRenames > 0) {
        publication.failedRenames--
        throw Object.assign(new Error('EBUSY: snapshot publication is locked'), { code: 'EBUSY' })
      }
      const wait = publication.wait
      if (args[1] === publication.path && wait) {
        publication.entered?.()
        await wait
      }
      return actual.rename(...args)
    }
  }
})
vi.mock('../browser-cookie-clear-store', async (importOriginal) => ({
  ...(await importOriginal<typeof ClearStore>()),
  openCookieClearStore: (target: { cookies: { get: () => Promise<Cookie[]> } }) => ({
    readAllCdpCookies: () => target.cookies.get(),
    dispose: () => {}
  })
}))

let directory: string
let trackers: typeof Trackers
const settle = () => new Promise((resolve) => setImmediate(resolve))

// Each case models a fresh process; static imports would retain its predecessor's trackers and owner.
beforeEach(async () => {
  vi.resetModules()
  publication.path = null
  publication.entered = null
  publication.wait = null
  publication.failedRemovals = 0
  publication.failedRenames = 0
  directory = mkdtempSync(join(tmpdir(), 'orca-cookie-profile-cutover-'))
  trackers = await import('./browser-session-cookie-tracker')
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(text, 'utf8'),
    decryptString: (cipher) => cipher.toString('utf8'),
    describeProtectionGap: () => null
  })
})

afterEach(() => {
  for (const filePath of trackers.sessionCookieTrackers.keys()) {
    trackers.stopTrackingSessionCookies(filePath)
  }
  sessions.clear()
  vi.useRealTimers()
  rmSync(directory, { recursive: true, force: true })
})

it('a cutover flush preserves a late A cookie change without writing it into B or replaying an old A snapshot', async () => {
  const snapshots = await import('./browser-session-cookie-snapshot-file')
  const restore = await import('./browser-session-cookie-restore')
  snapshots.configureBrowserSessionCookieSnapshots(directory)
  const a = fakeSession()
  const aPartition = 'persist:browser-profile-A'
  sessions.set(aPartition, a)
  const aProfile = {
    id: 'default',
    scope: 'default',
    partition: aPartition,
    label: 'Default',
    source: null
  } satisfies BrowserSessionProfile
  const aFile = snapshots.snapshotPath('default')
  await snapshots.writeSessionCookieSnapshot(aFile, [
    { ...sessionCookie('sid', 'example.com'), value: 'original-A' }
  ])
  await restore.restoreBrowserSessionCookies([aProfile])
  await a.cookies.set({ url: 'https://example.com/', name: 'sid', value: 'A', secure: true })
  await settle()
  const originalRead = a.cookies.get
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  a.cookies.get = async (filter) => {
    const captured = await originalRead(filter)
    entered.resolve()
    await release.promise
    return captured
  }
  const flushing = restore.flushBrowserSessionCookiesForProfileSwitch()
  await entered.promise
  try {
    await a.cookies.set({ url: 'https://example.com/', name: 'sid', value: 'late-A', secure: true })
    await settle()
    snapshots.configureBrowserSessionCookieSnapshots(join(directory, 'B'))
    const b = fakeSession()
    const bPartition = 'persist:browser-profile-B'
    sessions.set(bPartition, b)
    await restore.restoreBrowserSessionCookies([{ ...aProfile, partition: bPartition }])
    await b.cookies.set({ url: 'https://example.com/', name: 'sid', value: 'B', secure: true })
    await settle()
    release.resolve()
    await flushing
    a.cookies.get = originalRead
    await restore.flushBrowserSessionCookiesForProfileSwitch()
    expect(
      (await snapshots.readSessionCookieSnapshot(aFile))?.map((cookie) => cookie.value)
    ).toEqual(['late-A'])
    expect(
      (await snapshots.readSessionCookieSnapshot(snapshots.snapshotPath('default')))?.map(
        (cookie) => cookie.value
      )
    ).toEqual(['B'])
    await restore.restoreBrowserSessionCookies([aProfile], directory)
    expect((await a.cookies.get()).map((cookie) => cookie.value)).toEqual(['late-A'])
  } finally {
    release.resolve()
    a.cookies.get = originalRead
    await flushing
  }
})

it('awaits atomic A publication before resolving its flush and keeps late writes out of B', async () => {
  const snapshots = await import('./browser-session-cookie-snapshot-file')
  const restore = await import('./browser-session-cookie-restore')
  snapshots.configureBrowserSessionCookieSnapshots(directory)
  const a = fakeSession()
  const aProfile = {
    id: 'default',
    scope: 'default',
    partition: 'persist:browser-profile-A',
    label: 'Default',
    source: null
  } satisfies BrowserSessionProfile
  sessions.set(aProfile.partition, a)
  const aFile = snapshots.snapshotPath('default')
  await snapshots.writeSessionCookieSnapshot(aFile, [
    { ...sessionCookie('sid', 'example.com'), value: 'old-A' }
  ])
  await restore.restoreBrowserSessionCookies([aProfile])
  await a.cookies.set({ url: 'https://example.com/', name: 'sid', value: 'A', secure: true })
  await settle()

  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  publication.path = aFile
  publication.entered = entered.resolve
  publication.wait = release.promise
  const flushing = restore.flushBrowserSessionCookiesForProfileSwitch()
  let finished = false
  void flushing.then(
    () => {
      finished = true
    },
    () => {
      finished = true
    }
  )
  try {
    await settle()
    expect(finished).toBe(false)
    await entered.promise
    expect((await snapshots.readSessionCookieSnapshot(aFile))?.[0].value).toBe('old-A')
    await a.cookies.set({ url: 'https://example.com/', name: 'sid', value: 'late-A', secure: true })
    await settle()
    snapshots.configureBrowserSessionCookieSnapshots(join(directory, 'B'))
    const bFile = snapshots.snapshotPath('default')
    await snapshots.writeSessionCookieSnapshot(bFile, [
      { ...sessionCookie('sid', 'example.com'), value: 'B' }
    ])
    release.resolve()
    await flushing
    await restore.flushBrowserSessionCookiesForProfileSwitch()
    expect((await snapshots.readSessionCookieSnapshot(aFile))?.[0].value).toBe('late-A')
    expect((await snapshots.readSessionCookieSnapshot(bFile))?.[0].value).toBe('B')
    if (process.platform !== 'win32') {
      expect(statSync(aFile).mode & 0o777).toBe(0o600)
      expect(statSync(bFile).mode & 0o777).toBe(0o600)
      expect(statSync(dirname(aFile)).mode & 0o777).toBe(0o700)
      expect(statSync(dirname(bFile)).mode & 0o777).toBe(0o700)
    }
  } finally {
    release.resolve()
    await flushing
  }
})

it.each([false, true])(
  'strict cutover retries stale disk cookies after an exhausted background retry (partial=%s)',
  async (partial) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const snapshots = await import('./browser-session-cookie-snapshot-file')
    const restore = await import('./browser-session-cookie-restore')
    const clear = await import('./browser-session-cookie-clear')
    snapshots.configureBrowserSessionCookieSnapshots(directory)
    const partition = 'persist:strict-stale-A'
    const profile: BrowserSessionProfile = {
      id: 'default',
      scope: 'default',
      partition,
      label: 'Default',
      source: null
    }
    const jar = fakeSession()
    sessions.set(partition, jar)
    await snapshots.writeSessionCookieSnapshot(snapshots.snapshotPath('default'), [
      sessionCookie('sid', 'example.com'),
      sessionCookie('SID', 'google.com')
    ])
    await restore.restoreBrowserSessionCookies([profile])
    publication.path = snapshots.snapshotPath('default')
    publication.failedRemovals = Number.POSITIVE_INFINITY
    publication.failedRenames = Number.POSITIVE_INFINITY
    const target = session.fromPartition(partition)
    if (partial) {
      await jar.cookies.remove('https://google.com/', 'SID')
      await expect(
        clear.persistBrowserCookieClear(target, (cookie) => cookie.domain === 'google.com')
      ).rejects.toThrow('EBUSY')
    } else {
      await expect(clear.clearBrowserCookieJar(target)).rejects.toThrow('EBUSY')
    }
    await vi.advanceTimersByTimeAsync(30_000)
    await Promise.all([...trackers.sessionCookieTrackers.values()].map((tracker) => tracker.saving))
    await expect(restore.flushBrowserSessionCookiesForProfileSwitch()).rejects.toThrow('EBUSY')
    publication.failedRemovals = 0
    publication.failedRenames = 0
    await restore.flushBrowserSessionCookiesForProfileSwitch()
    for (const path of trackers.sessionCookieTrackers.keys()) {
      trackers.stopTrackingSessionCookies(path)
    }
    // Model a fresh process, not an already-restored native jar.
    vi.resetModules()
    trackers = await import('./browser-session-cookie-tracker')
    const reopened = fakeSession()
    sessions.set(partition, reopened)
    const restartSnapshots = await import('./browser-session-cookie-snapshot-file')
    restartSnapshots.configureBrowserSessionCookieSnapshots(directory)
    const restarted = await import('./browser-session-cookie-restore')
    await restarted.restoreBrowserSessionCookies([profile])
    expect(reopened.names()).toEqual(partial ? ['sid'] : [])
  }
)
