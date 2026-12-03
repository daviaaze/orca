import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  createLocalOrcaProfile,
  ensureActiveOrcaProfile,
  getOrcaProfileListState
} from '../../orca-profiles/profile-index-store'
import { persistProfileProjectMoveIntent } from '../../orca-profiles/project-transfer/profile-project-move-intent'
import { profileProjectMoveIntentPath } from '../../orca-profiles/project-transfer/profile-project-move-record'
import { hashProfileStatePayload } from '../../persistence/profile-state/documents/profile-state-document-validation'
import { applyProfileLaunchOverride } from './profile-launch-override'

let directory = ''
let destination = ''
const originalArgv = process.argv

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-profile-launch-'))
  installFakeAppEnvironment({ getPath: () => directory })
  ensureActiveOrcaProfile(directory)
  destination = createLocalOrcaProfile({ name: 'B' }, directory).profile.id
  process.argv = ['orca']
})

afterEach(() => {
  process.argv = originalArgv
  rmSync(directory, { recursive: true, force: true })
})

it.each(['equals', 'separate'])(
  'commits the explicitly requested profile with %s syntax',
  async (syntax) => {
    process.argv.push(
      ...(syntax === 'equals' ? [`--orca-profile=${destination}`] : ['--orca-profile', destination])
    )

    await applyProfileLaunchOverride(directory)

    expect(getOrcaProfileListState(directory).activeProfileId).toBe(destination)
  }
)

it.each([
  ['--orca-profile=deleted-profile'],
  ['--orca-profile='],
  ['--orca-profile'],
  ['--orca-profile', '--no-sandbox'],
  ['--orca-profile=../outside'],
  ['--orca-profile=local-default', '--orca-profile=deleted-profile']
])(
  'refuses an explicit invalid request without changing the active profile: %j',
  async (...arguments_) => {
    process.argv.push(...arguments_)

    await expect(applyProfileLaunchOverride(directory)).rejects.toThrow('orca-profile')
    expect(getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
  }
)

it('does not interpret document arguments after the option terminator as a profile request', async () => {
  process.argv.push('--', `--orca-profile=${destination}`)

  await applyProfileLaunchOverride(directory)

  expect(getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
})

it('recovers the requested profile before committing it and refuses an unrecoverable move', async () => {
  const other = createLocalOrcaProfile({ name: 'C' }, directory).profile.id
  const id = randomUUID()
  const hash = hashProfileStatePayload('{}')
  persistProfileProjectMoveIntent(directory, {
    version: 1,
    id,
    sourceProfileId: destination,
    targetProfileId: other,
    expectedSourceRevision: 0,
    expectedTargetRevision: 0,
    sourceBeforeHash: hash,
    targetBeforeHash: hash,
    sourceAfterHash: hash,
    targetAfterHash: hash,
    sourceAfterJson: '{}',
    targetAfterJson: '{}'
  })
  process.argv.push(`--orca-profile=${destination}`)

  await expect(applyProfileLaunchOverride(directory)).rejects.toThrow(
    'no longer has two SQLite participants'
  )
  expect(getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
  expect(existsSync(profileProjectMoveIntentPath(directory, id))).toBe(true)
})
