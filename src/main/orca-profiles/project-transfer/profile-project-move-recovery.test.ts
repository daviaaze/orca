import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { Store } from '../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  makeRepo
} from '../../persistence/persistence-test-harness'
import { hashProfileStatePayload } from '../../persistence/profile-state/documents/profile-state-document-validation'
import * as index from '../profile-index-store'
import { getOrcaProfileDataFile, initOrcaProfilePaths } from '../profile-storage-paths'
import { transferActiveProfileProject } from './profile-active-transfer'
import * as domainState from './profile-project-domain-state'
import * as moveRecovery from './profile-project-move-intent'
import { readPendingProfileProjectMoveIntents } from './profile-project-move-record'
import { readProfileStateWithRevision } from './profile-project-state-file'
import { removeSourceRepo } from './profile-project-source-removal'
import { transferOrcaProfileProject } from './profile-project-transfer'
import { deleteOrcaProfile } from '../profile-deletion'
import { readProfileDeletionIntents } from '../storage/profile-deletion-intent'

vi.mock('electron', () => ({ safeStorage: { isEncryptionAvailable: () => false } }))

let directory = ''
let active: Store
let target = ''
let otherSource = ''
let otherTarget = ''
const repo = makeRepo({ id: 'moved-repo', path: '/tmp/orca-move-recovery-repo' })

async function seedProfile(profileId: string, includeRepo = false): Promise<Store> {
  const store = createSqliteTestStore(Store, {
    profileId,
    dataFile: getOrcaProfileDataFile(profileId, directory)
  })
  if (includeRepo) {
    store.addRepo(repo)
  }
  await store.flushPendingOrThrowAsync()
  return store
}

function interruptMove(sourceProfileId: string, targetProfileId: string): void {
  const write = domainState.writeProfileProjectDomainChanges
  const failure = vi
    .spyOn(domainState, 'writeProfileProjectDomainChanges')
    .mockImplementation((profileId, userDataPath, changes) => {
      if (profileId === sourceProfileId) {
        throw new Error('interrupted source commit')
      }
      write(profileId, userDataPath, changes)
    })
  try {
    expect(() =>
      transferOrcaProfileProject(
        { sourceProfileId, targetProfileId, repoId: repo.id, mode: 'move' },
        directory
      )
    ).toThrow('interrupted source commit')
  } finally {
    failure.mockRestore()
  }
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'orca-project-move-recovery-'))
  installFakeAppEnvironment({ getPath: () => directory })
  initOrcaProfilePaths()
  index.ensureActiveOrcaProfile(directory)
  target = index.createLocalOrcaProfile({ name: 'B' }, directory).profile.id
  otherSource = index.createLocalOrcaProfile({ name: 'C' }, directory).profile.id
  otherTarget = index.createLocalOrcaProfile({ name: 'D' }, directory).profile.id
  active = await seedProfile('local-default', true)
  await (await seedProfile(target)).freezeWritesAsync()
  await (await seedProfile(otherSource, true)).freezeWritesAsync()
  await (await seedProfile(otherTarget)).freezeWritesAsync()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

describe('profile move recovery source ownership', () => {
  it.each(
    [1, 2].flatMap((version) =>
      ['named', 'nameless', 'other-owner'].map((label) => ({ version, label }))
    )
  )('preserves version $version journal with $label live-source metadata', ({ version, label }) => {
    const sourceBefore = readProfileStateWithRevision('local-default', directory)
    const targetBefore = readProfileStateWithRevision(target, directory)
    interruptMove('local-default', target)
    if (version === 1) {
      const [intent] = readPendingProfileProjectMoveIntents(directory)
      const targetAfter = readProfileStateWithRevision(target, directory)
      const sourceAfterJson = JSON.stringify(removeSourceRepo(sourceBefore.state, repo.id))
      moveRecovery.removeProfileProjectMoveIntent(directory, intent!.id)
      moveRecovery.persistProfileProjectMoveIntent(directory, {
        version: 1,
        id: intent!.id,
        sourceProfileId: 'local-default',
        targetProfileId: target,
        expectedSourceRevision: sourceBefore.revision!,
        expectedTargetRevision: targetBefore.revision!,
        sourceBeforeHash: hashProfileStatePayload(sourceBefore.serialized!),
        targetBeforeHash: hashProfileStatePayload(targetBefore.serialized!),
        sourceAfterHash: hashProfileStatePayload(sourceAfterJson),
        targetAfterHash: hashProfileStatePayload(targetAfter.serialized!),
        sourceAfterJson,
        targetAfterJson: targetAfter.serialized!
      })
    }
    const journals = readPendingProfileProjectMoveIntents(directory)
    const profileIndex = index.loadOrCreateProfileIndex(directory)
    const committedTarget = domainState.readProfileProjectTransferState(target, directory)

    expect(() =>
      moveRecovery.recoverPendingProfileProjectMoves(directory, target, {
        liveProfileIds: new Set(['local-default']),
        liveSource: () => ({
          profileId: label === 'other-owner' ? otherSource : 'local-default',
          repos: [{ id: repo.id, displayName: label === 'nameless' ? '' : repo.displayName }]
        })
      })
    ).toThrow(
      expect.objectContaining({
        message: 'profile_move_recovery_requires_source_maintenance',
        projectName: label === 'named' ? repo.displayName : undefined
      })
    )

    expect(readProfileStateWithRevision('local-default', directory)).toEqual(sourceBefore)
    expect(domainState.readProfileProjectTransferState(target, directory)).toEqual(committedTarget)
    expect(readPendingProfileProjectMoveIntents(directory)).toEqual(journals)
    expect(index.loadOrCreateProfileIndex(directory)).toEqual(profileIndex)
  })

  it('refuses deletion without changing either journal or index when a move source is live', async () => {
    interruptMove('local-default', target)
    const journals = readPendingProfileProjectMoveIntents(directory)
    const profileIndex = index.loadOrCreateProfileIndex(directory)
    const source = readProfileStateWithRevision('local-default', directory)
    const destination = readProfileStateWithRevision(target, directory)

    await expect(deleteOrcaProfile(target, { userDataPath: directory })).rejects.toThrow(
      'profile_move_recovery_requires_source_maintenance'
    )

    expect(readPendingProfileProjectMoveIntents(directory)).toEqual(journals)
    expect(readProfileDeletionIntents(directory)).toEqual([])
    expect(index.loadOrCreateProfileIndex(directory)).toEqual(profileIndex)
    expect(readProfileStateWithRevision('local-default', directory)).toEqual(source)
    expect(readProfileStateWithRevision(target, directory)).toEqual(destination)
  })

  it.each(['inactive move', 'active copy'] as const)(
    'refuses unfiltered live-source replay during another %s',
    async (operation) => {
      interruptMove('local-default', target)
      const journals = readPendingProfileProjectMoveIntents(directory)
      const before = ['local-default', target, otherSource, otherTarget].map((profileId) =>
        domainState.readProfileProjectTransferState(profileId, directory)
      )
      const maintenance =
        operation === 'active copy' ? await active.beginProfileMaintenance() : undefined
      expect(() =>
        transferOrcaProfileProject(
          {
            sourceProfileId: operation === 'active copy' ? 'local-default' : otherSource,
            targetProfileId: otherTarget,
            repoId: repo.id,
            mode: operation === 'active copy' ? 'copy' : 'move'
          },
          directory
        )
      ).toThrow('profile_move_recovery_requires_source_maintenance')
      await maintenance?.resume()

      expect(
        ['local-default', target, otherSource, otherTarget].map((profileId) =>
          domainState.readProfileProjectTransferState(profileId, directory)
        )
      ).toEqual(before)
      expect(readPendingProfileProjectMoveIntents(directory)).toEqual(journals)
      expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
    }
  )

  it('preflights every source before replaying any of the selected journals', () => {
    interruptMove(otherSource, otherTarget)
    const [offline] = readPendingProfileProjectMoveIntents(directory)
    moveRecovery.removeProfileProjectMoveIntent(directory, offline!.id)
    interruptMove('local-default', target)
    const live = readPendingProfileProjectMoveIntents(directory).find(
      (intent) => intent.sourceProfileId === 'local-default'
    )!
    moveRecovery.removeProfileProjectMoveIntent(directory, live.id)
    moveRecovery.persistProfileProjectMoveIntent(directory, {
      ...offline!,
      id: '00000000-0000-0000-0000-000000000001'
    })
    moveRecovery.persistProfileProjectMoveIntent(directory, {
      ...live,
      id: '00000000-0000-0000-0000-000000000002'
    })
    const journals = readPendingProfileProjectMoveIntents(directory)
    const before = [otherSource, otherTarget, 'local-default', target].map((profileId) =>
      domainState.readProfileProjectTransferState(profileId, directory)
    )

    expect(() =>
      moveRecovery.recoverPendingProfileProjectMoves(directory, undefined, {
        liveProfileIds: new Set(['local-default'])
      })
    ).toThrow('profile_move_recovery_requires_source_maintenance')

    expect(
      [otherSource, otherTarget, 'local-default', target].map((profileId) =>
        domainState.readProfileProjectTransferState(profileId, directory)
      )
    ).toEqual(before)
    expect(readPendingProfileProjectMoveIntents(directory)).toEqual(journals)
  })

  it('still performs a domain-owned active-source move while its writer is in maintenance', async () => {
    const result = await transferActiveProfileProject(
      {
        sourceProfileId: 'local-default',
        targetProfileId: target,
        repoId: repo.id,
        mode: 'move'
      },
      directory,
      active,
      async () => {
        throw new Error('unexpected source reopen')
      }
    )

    expect(result.status).toBe('transferred')
    expect(
      domainState.readProfileProjectTransferState('local-default', directory).state.repos
    ).toEqual([])
    expect(domainState.readProfileProjectTransferState(target, directory).state.repos).toEqual([
      expect.objectContaining({ id: repo.id })
    ])
    expect(readPendingProfileProjectMoveIntents(directory)).toEqual([])
    expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
    await expect(active.flushPendingOrThrowAsync()).rejects.toThrow('persistence is finalized')
  })

  it('allows journal-only cleanup for an already committed live-source move', () => {
    const cleanup = vi
      .spyOn(moveRecovery, 'removeProfileProjectMoveIntent')
      .mockImplementation(() => {
        throw new Error('interrupted journal cleanup')
      })
    try {
      expect(() =>
        transferOrcaProfileProject(
          {
            sourceProfileId: 'local-default',
            targetProfileId: target,
            repoId: repo.id,
            mode: 'move'
          },
          directory
        )
      ).toThrow('interrupted journal cleanup')
    } finally {
      cleanup.mockRestore()
    }
    const sourceBefore = domainState.readProfileProjectTransferState('local-default', directory)
    const targetBefore = domainState.readProfileProjectTransferState(target, directory)

    expect(
      moveRecovery.recoverPendingProfileProjectMoves(directory, target, {
        liveProfileIds: new Set(['local-default'])
      })
    ).toBe(1)

    expect(domainState.readProfileProjectTransferState('local-default', directory)).toEqual(
      sourceBefore
    )
    expect(domainState.readProfileProjectTransferState(target, directory)).toEqual(targetBefore)
    expect(readPendingProfileProjectMoveIntents(directory)).toEqual([])
  })
})
