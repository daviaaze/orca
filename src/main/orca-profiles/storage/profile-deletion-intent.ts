import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_LOCAL_ORCA_PROFILE_ID,
  getOrcaProfileBrowserPartitionSegment,
  type OrcaProfileIndex,
  type OrcaProfileSummary
} from '../../../shared/orca-profiles/orca-profiles'
import {
  bestEffortFsyncDirectorySync,
  fsyncFileSync
} from '../../../shared/secure-storage/secure-file'
import { isRecord } from '../../persistence/profile-state/documents/profile-state-document-validation'
import { orcaProfileDeleteBlockedReason } from '../../../shared/orca-profiles/orca-profile-edits'
import { orcaProfilesOpenedThisRun } from '../profiles-opened-this-run'
import {
  profileDeletionPathInfo,
  type ProfileDeletionDirectoryIdentity
} from './profile-deletion-paths'
import {
  cachedProfileDeletionIntents,
  rememberProfileDeletionIntents
} from './profile-deletion-index-state'

const PROFILE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const DIGEST = /^[a-f0-9]{64}$/
const RETIRED_SUFFIX = /^\d+-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const MAX_INTENT_BYTES = 1024 * 1024

export type ProfileDeletionIntent = {
  version: 1
  profileId: string
  profileDigest: string
  createdAt: number
  retiredSuffix: string
  directoryIdentity: ProfileDeletionDirectoryIdentity | null
  partitions: { name: string; identity: ProfileDeletionDirectoryIdentity | null }[]
}

export function assertDeletableProfileId(profileId: string): void {
  if (!PROFILE_ID.test(profileId)) {
    throw new Error('invalid_orca_profile_id')
  }
}

export function profileDeletionDigest(profile: OrcaProfileSummary): string {
  return createHash('sha256').update(JSON.stringify(profile)).digest('hex')
}

export function profileDeletionMatches(
  intent: ProfileDeletionIntent,
  profile: OrcaProfileSummary
): boolean {
  return (
    intent.profileId === profile.id &&
    intent.createdAt === profile.createdAt &&
    intent.profileDigest === profileDeletionDigest(profile)
  )
}

export function withoutPendingProfileDeletions(
  index: OrcaProfileIndex,
  intents: readonly ProfileDeletionIntent[]
): OrcaProfileIndex {
  const opened = orcaProfilesOpenedThisRun()
  return {
    ...index,
    profiles: index.profiles.filter(
      (profile) =>
        !intents.some(
          (intent) =>
            profileDeletionMatches(intent, profile) &&
            !orcaProfileDeleteBlockedReason(profile, index.activeProfileId, opened)
        )
    )
  }
}

export function profileDeletionIntentDirectory(userDataPath: string): string {
  return join(userDataPath, 'profile-deletion-intents')
}

export function profileDeletionTombstoneName(intent: ProfileDeletionIntent): string {
  return `${intent.profileId}.deleted-${intent.retiredSuffix}`
}

export function isProfileDeletionPartitionName(profileId: string, name: string): boolean {
  const prefix = `orca-profile-${getOrcaProfileBrowserPartitionSegment(profileId)}-browser-`
  return (
    /^orca-browser-v1-[a-f0-9]{64}$/.test(name) ||
    name === `${prefix}default` ||
    (name.startsWith(`${prefix}session-`) &&
      PROFILE_ID.test(name.slice(`${prefix}session-`.length)))
  )
}

export function persistProfileDeletionIntent(
  userDataPath: string,
  intent: ProfileDeletionIntent
): void {
  assertDeletableProfileId(intent.profileId)
  const validated = parseIntent(intent, intent.profileId)
  const contents = JSON.stringify(validated)
  const intents =
    cachedProfileDeletionIntents(userDataPath) ?? readProfileDeletionIntents(userDataPath)
  if (Buffer.byteLength(contents, 'utf8') > MAX_INTENT_BYTES) {
    throw new Error('orca_profile_delete_invalid_intent')
  }
  const directory = profileDeletionIntentDirectory(userDataPath)
  const info = profileDeletionPathInfo(userDataPath, directory)
  if (info && !info.isDirectory()) {
    throw new Error('orca_profile_delete_invalid_intent_directory')
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  bestEffortFsyncDirectorySync(userDataPath)
  const path = join(directory, `${intent.profileId}.json`)
  if (profileDeletionPathInfo(userDataPath, path)) {
    throw new Error('orca_profile_delete_already_pending')
  }
  const temporaryPath = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporaryPath, contents, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    fsyncFileSync(temporaryPath)
    renameSync(temporaryPath, path)
    bestEffortFsyncDirectorySync(directory)
    rememberProfileDeletionIntents(userDataPath, [...intents, validated])
  } finally {
    rmSync(temporaryPath, { force: true })
  }
}

export function readProfileDeletionIntents(userDataPath: string): ProfileDeletionIntent[] {
  const directory = profileDeletionIntentDirectory(userDataPath)
  const info = profileDeletionPathInfo(userDataPath, directory)
  if (!info) {
    rememberProfileDeletionIntents(userDataPath, [])
    return []
  }
  if (!info.isDirectory()) {
    throw new Error('orca_profile_delete_invalid_intent_directory')
  }
  const intents: ProfileDeletionIntent[] = []
  for (const name of readdirSync(directory)) {
    if (!name.endsWith('.json')) {
      continue
    }
    const profileId = name.slice(0, -5)
    assertDeletableProfileId(profileId)
    const path = join(directory, name)
    const file = profileDeletionPathInfo(userDataPath, path)
    if (!file?.isFile() || file.size > MAX_INTENT_BYTES) {
      throw new Error('orca_profile_delete_invalid_intent')
    }
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    intents.push(parseIntent(parsed, profileId))
  }
  rememberProfileDeletionIntents(userDataPath, intents)
  return intents
}

export function removeProfileDeletionIntent(
  userDataPath: string,
  intent: ProfileDeletionIntent
): void {
  const directory = profileDeletionIntentDirectory(userDataPath)
  const path = join(directory, `${intent.profileId}.json`)
  const intents = readProfileDeletionIntents(userDataPath)
  const current = intents.find((entry) => entry.profileId === intent.profileId)
  if (!current || JSON.stringify(current) !== JSON.stringify(intent)) {
    throw new Error('orca_profile_delete_intent_changed')
  }
  rmSync(path)
  bestEffortFsyncDirectorySync(directory)
  rememberProfileDeletionIntents(
    userDataPath,
    intents.filter((entry) => entry.profileId !== intent.profileId)
  )
}

function parseIdentity(value: unknown): ProfileDeletionDirectoryIdentity | null {
  if (value === null) {
    return null
  }
  if (
    !isRecord(value) ||
    !Number.isSafeInteger(value.dev) ||
    !Number.isSafeInteger(value.ino) ||
    typeof value.birthtimeMs !== 'number' ||
    !Number.isFinite(value.birthtimeMs)
  ) {
    throw new Error('orca_profile_delete_invalid_identity')
  }
  const { dev, ino, birthtimeMs } = value
  if (typeof dev !== 'number' || typeof ino !== 'number') {
    throw new Error('orca_profile_delete_invalid_identity')
  }
  return { dev, ino, birthtimeMs }
}

function parseIntent(value: unknown, profileId: string): ProfileDeletionIntent {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    value.profileId !== profileId ||
    profileId === DEFAULT_LOCAL_ORCA_PROFILE_ID ||
    typeof value.createdAt !== 'number' ||
    !Number.isFinite(value.createdAt) ||
    typeof value.profileDigest !== 'string' ||
    !DIGEST.test(value.profileDigest) ||
    typeof value.retiredSuffix !== 'string' ||
    !RETIRED_SUFFIX.test(value.retiredSuffix) ||
    !Array.isArray(value.partitions) ||
    value.partitions.length > 4096
  ) {
    throw new Error('orca_profile_delete_invalid_intent')
  }
  const partitions = value.partitions.map((partition: unknown) => {
    if (
      !isRecord(partition) ||
      typeof partition.name !== 'string' ||
      !isProfileDeletionPartitionName(profileId, partition.name)
    ) {
      throw new Error('orca_profile_delete_invalid_partition')
    }
    return { name: partition.name, identity: parseIdentity(partition.identity) }
  })
  if (new Set(partitions.map((partition) => partition.name)).size !== partitions.length) {
    throw new Error('orca_profile_delete_invalid_partition')
  }
  return {
    version: 1,
    profileId,
    profileDigest: value.profileDigest,
    createdAt: value.createdAt,
    retiredSuffix: value.retiredSuffix,
    directoryIdentity: parseIdentity(value.directoryIdentity),
    partitions
  }
}
