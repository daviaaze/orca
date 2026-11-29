import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { configureBrowserExtensionProfileDataDirectory } from '../extensions/profile-storage/browser-extension-profile-data-directory'
import { getBrowserExtensionProfileStateStore } from '../extensions/profile-storage/browser-extension-profile-state-store'
import { getBrowserExtensionSyncStorageStore } from '../extensions/profile-storage/browser-extension-sync-storage-store'
import { getBrowserExtensionDnrStore } from '../extensions/declarative-net-request/session/browser-extension-dnr-store'
import { configureBrowserSitePermissionStore } from '../site-settings/permissions/browser-site-permission-store'
import { savedBrowserSitePermissions } from '../site-settings/permissions/browser-site-permission-memory'
import {
  configureBrowserPasswordVaults,
  getBrowserPasswordVault
} from '../../browser-passwords/browser-password-vaults'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

const roots: string[] = []
const extension = { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', version: '1.0' }
const site = 'https://profile-isolation.invalid'

function profile(name: string): string {
  const root = mkdtempSync(join(tmpdir(), `orca-browser-${name}-`))
  roots.push(root)
  configureBrowserExtensionProfileDataDirectory(root)
  configureBrowserSitePermissionStore(root)
  configureBrowserPasswordVaults(root)
  return root
}

afterEach(async () => {
  await Promise.all([
    getBrowserExtensionProfileStateStore().flush(),
    getBrowserExtensionSyncStorageStore().flush(),
    getBrowserExtensionDnrStore().flush()
  ])
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

it('keeps extension grants, sync data and session rules local across A → B → A, including late writes', async () => {
  const a = profile('A')
  const stateA = getBrowserExtensionProfileStateStore()
  const syncA = getBrowserExtensionSyncStorageStore()
  const rulesA = getBrowserExtensionDnrStore()
  stateA.update('default', extension.id, (state) => ({ ...state, grantedPermissions: ['tabs'] }))
  syncA.write('default', extension.id, { marker: 'A' })
  rulesA.writeSessionRules('default', extension, [
    { id: 1, priority: 1, action: { type: 'block' }, condition: { urlFilter: 'A' } }
  ])

  const b = profile('B')
  expect(
    getBrowserExtensionProfileStateStore().read('default', extension.id).grantedPermissions
  ).toEqual([])
  expect(getBrowserExtensionSyncStorageStore().read('default', extension.id)).toEqual({})
  expect(getBrowserExtensionDnrStore().readSessionRules('default', extension)).toEqual([])
  getBrowserExtensionSyncStorageStore().write('default', extension.id, { marker: 'B' })

  syncA.write('default', extension.id, { marker: 'late-A' })
  await Promise.all([stateA.flush(), syncA.flush()])
  expect(getBrowserExtensionSyncStorageStore().read('default', extension.id)).toEqual({
    marker: 'B'
  })
  configureBrowserExtensionProfileDataDirectory(a)
  expect(getBrowserExtensionSyncStorageStore().read('default', extension.id)).toEqual({
    marker: 'late-A'
  })
  expect(
    getBrowserExtensionProfileStateStore().read('default', extension.id).grantedPermissions
  ).toEqual(['tabs'])
  expect(getBrowserExtensionDnrStore().readSessionRules('default', extension)).toEqual([
    { id: 1, priority: 1, action: { type: 'block' }, condition: { urlFilter: 'A' } }
  ])
  configureBrowserExtensionProfileDataDirectory(b)
})

it('confines a late permission answer to the profile that asked, not the currently active default profile', () => {
  const a = profile('permissions-A')
  const memoryA = savedBrowserSitePermissions('default')
  const b = profile('permissions-B')
  const memoryB = savedBrowserSitePermissions('default')
  memoryB.set(site, ['notifications'], 'block')
  memoryA.set(site, ['notifications'], 'allow')
  expect(memoryB.get(site, 'notifications')).toBe('block')
  configureBrowserSitePermissionStore(a)
  expect(savedBrowserSitePermissions('default').get(site, 'notifications')).toBe('allow')
  configureBrowserSitePermissionStore(b)
})

it('keeps a captured A vault writable in A while B owns the same browser profile id', () => {
  const a = profile('vault-A')
  const vaultA = getBrowserPasswordVault('default')
  expect(vaultA.add({ origin: site, username: 'A', password: 'synthetic-A' }).ok).toBe(true)
  profile('vault-B')
  const vaultB = getBrowserPasswordVault('default')
  expect(vaultB.list()).toEqual({ ok: true, value: [] })
  expect(vaultB.add({ origin: site, username: 'B', password: 'synthetic-B' }).ok).toBe(true)
  expect(vaultA.add({ origin: site, username: 'late-A', password: 'synthetic-late-A' }).ok).toBe(
    true
  )
  const inB = vaultB.list()
  expect(inB.ok && inB.value.map((entry) => entry.username)).toEqual(['B'])
  configureBrowserPasswordVaults(a)
  const inA = getBrowserPasswordVault('default').list()
  expect(inA.ok && inA.value.map((entry) => entry.username)).toEqual(['A', 'late-A'])
})
