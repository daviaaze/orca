import { afterEach, beforeEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { quitLab } from './profile-quit-test-fixture'
import { fakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { Store } from '../../persistence/loading-store/store'
import { createSqliteTestStore } from '../../persistence/persistence-test-harness'

let directory = ''
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-terminal-profile-'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

export async function startQuitLab() {
  // Reload process-lifetime seals after the fixture reset so terminal cases cannot affect one another.
  const { setAppEnvironment } = await import('../../../shared/app-lifecycle/app-environment')
  setAppEnvironment(fakeAppEnvironment({ getPath: () => directory }))
  const index = await import('../../orca-profiles/profile-index-store')
  const paths = await import('../../orca-profiles/profile-storage-paths')
  const stores = await import('../../persistence/loading-store/store-swap')
  const exclusion = await import('../profile-startup/profile-store-exclusion')
  const browserAdmission = await import('../../browser/sessions/browser-profile-admission')
  vi.spyOn(browserAdmission, 'hasBrowserProfileOwner').mockReturnValue(false)
  const { swapActiveProfile } = await import('../profile-startup/swap-active-profile')
  const { installMainProcessQuitHandlers } = await import('./main-process-quit')
  paths.initOrcaProfilePaths()
  const active = index.ensureActiveOrcaProfile(directory)
  const outgoing = createSqliteTestStore(Store, {
    profileId: active.profile.id,
    dataFile: active.dataFile
  })
  quitLab.state.store = stores.makeSwappableStore(outgoing)
  quitLab.state.activeOrcaProfile = active
  const target = index.createLocalOrcaProfile({ name: 'B' }, directory).profile.id
  installMainProcessQuitHandlers()
  return { directory, index, paths, stores, exclusion, swapActiveProfile, active, outgoing, target }
}
