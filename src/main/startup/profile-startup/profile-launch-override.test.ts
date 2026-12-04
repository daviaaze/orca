import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  createLocalOrcaProfile,
  ensureActiveOrcaProfile,
  getOrcaProfileListState,
  loadOrCreateProfileIndex,
  writeProfileIndex
} from '../../orca-profiles/profile-index-store'
import { persistProfileProjectMoveIntent } from '../../orca-profiles/project-transfer/profile-project-move-intent'
import { profileProjectMoveIntentPath } from '../../orca-profiles/project-transfer/profile-project-move-record'
import { hashProfileStatePayload } from '../../persistence/profile-state/documents/profile-state-document-validation'
import { applyProfileLaunchOverride } from './profile-startup-state'
import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'
import { getOrcaProfileIndexPath } from '../../orca-profiles/profile-storage-paths'
import {
  resetManagedPolicyStateForTests,
  setManagedPolicyStateForTests
} from '../../orca-profiles/managed-policy/managed-policy-state'

const launchPrompt = vi.hoisted(() => vi.fn(async () => false))
vi.mock('./profile-launch-dialogs', () => ({ promptForMissingProfile: launchPrompt }))
let directory = ''
let destination = ''
const originalArgv = process.argv

beforeEach(() => {
  setManagedPolicyStateForTests({ status: 'none' })
  launchPrompt.mockReset()
  launchPrompt.mockResolvedValue(false)
  directory = mkdtempSync(join(tmpdir(), 'orca-profile-launch-'))
  installFakeAppEnvironment({ getPath: () => directory })
  ensureActiveOrcaProfile(directory)
  destination = createLocalOrcaProfile({ name: 'B' }, directory).profile.id
  process.argv = ['orca']
})

afterEach(() => {
  resetManagedPolicyStateForTests()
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

it.each(['local', 'cloud-linked-without-identity'])(
  'refuses an ineligible managed cold request without changing the index: %s',
  async (kind) => {
    const current = loadOrCreateProfileIndex(directory)
    if (kind === 'cloud-linked-without-identity') {
      const profiles: OrcaProfileSummary[] = current.profiles.map((profile) =>
        profile.id === destination ? { ...profile, kind: 'cloud-linked' } : profile
      )
      writeProfileIndex(getOrcaProfileIndexPath(directory), { ...current, profiles })
    }
    setManagedPolicyStateForTests({
      status: 'active',
      policy: { requireSignIn: true, offlineGraceHours: 72, source: 'dev-override' }
    })
    const indexPath = getOrcaProfileIndexPath(directory)
    const before = readFileSync(indexPath, 'utf8')
    process.argv.push(`--orca-profile=${destination}`)

    await expect(applyProfileLaunchOverride(directory)).rejects.toThrow(
      'local_profile_disabled_by_managed_policy'
    )
    expect(readFileSync(indexPath, 'utf8')).toBe(before)
  }
)

it('keeps local cold selection usable under a telemetry-only managed policy', async () => {
  setManagedPolicyStateForTests({
    status: 'active',
    policy: {
      requireSignIn: false,
      disableTelemetry: true,
      offlineGraceHours: 72,
      source: 'dev-override'
    }
  })

  await applyProfileLaunchOverride(directory, ['orca', `--orca-profile=${destination}`])

  expect(getOrcaProfileListState(directory).activeProfileId).toBe(destination)
})

it('opens the default rather than the last active profile only after an explicit fallback choice', async () => {
  await applyProfileLaunchOverride(directory, ['orca', `--orca-profile=${destination}`])
  const before = readFileSync(getOrcaProfileIndexPath(directory), 'utf8')
  const decision = Promise.withResolvers<boolean>()
  launchPrompt.mockImplementationOnce(() => decision.promise)
  const selection = applyProfileLaunchOverride(directory, ['orca', '--orca-profile=deleted'])
  expect(readFileSync(getOrcaProfileIndexPath(directory), 'utf8')).toBe(before)
  decision.resolve(true)
  await selection
  expect(getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
})
