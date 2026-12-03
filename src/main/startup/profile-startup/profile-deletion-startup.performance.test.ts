import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { createDefaultLocalOrcaProfile } from '../../../shared/orca-profiles/orca-profiles'
import * as intents from '../../orca-profiles/storage/profile-deletion-intent'
import * as recovery from '../../orca-profiles/storage/profile-deletion-recovery'
import * as projectMoves from '../../orca-profiles/project-transfer/profile-project-move-intent'
import * as backups from '../../orca-profiles/storage/profile-index-backup-recovery'
import * as paths from '../../orca-profiles/storage/profile-deletion-paths'
import { sweepDeletedProfileTombstones } from '../../orca-profiles/storage/profile-tombstone-sweep'
import { applyProfileLaunchOverride } from './profile-launch-override'

let directory = ''
installFakeAppEnvironment({ getPath: () => directory })

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-03T00:00:00Z') })
  directory = mkdtempSync(join(tmpdir(), 'orca-profile-deletion-startup-'))
  const profile = createDefaultLocalOrcaProfile(Date.now())
  mkdirSync(join(directory, 'profiles', profile.id), { recursive: true })
  writeFileSync(
    join(directory, 'orca-profile-index.json'),
    JSON.stringify({ schemaVersion: 1, activeProfileId: profile.id, profiles: [profile] })
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  removeTreeSync(directory)
})

it('fork profile recovery startup regression: an ordinary launch performs no synchronous recovery work', async () => {
  const journalReads = vi.spyOn(intents, 'readProfileDeletionIntents')
  const deletionReplays = vi.spyOn(recovery, 'recoverPendingProfileDeletions')
  const projectReplays = vi.spyOn(projectMoves, 'recoverPendingProfileProjectMoves')
  const backupReads = vi.spyOn(backups, 'recoverableBackupProfiles')
  const synchronousPathProbes = vi.spyOn(paths, 'profileDeletionPathInfo')

  await applyProfileLaunchOverride(directory, ['orca'])
  await sweepDeletedProfileTombstones(directory)

  expect(journalReads).toHaveBeenCalledTimes(0)
  expect(deletionReplays).toHaveBeenCalledTimes(0)
  expect(projectReplays).toHaveBeenCalledTimes(0)
  expect(backupReads).toHaveBeenCalledTimes(0)
  expect(synchronousPathProbes).toHaveBeenCalledTimes(0)
})
