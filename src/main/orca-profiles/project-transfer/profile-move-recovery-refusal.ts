import type { ProfileProjectMoveIntent } from './profile-project-move-record'

export type ProfileMoveRefusalSource = {
  profileId: string
  repos: readonly { id: string; displayName: string }[]
}

function collectRepoIds(payload: unknown, ids: Set<string>): void {
  if (Array.isArray(payload)) {
    for (const item of payload) {
      collectRepoIds(item, ids)
    }
  } else if (payload && typeof payload === 'object') {
    if (
      'id' in payload &&
      typeof payload.id === 'string' &&
      'displayName' in payload &&
      'path' in payload
    ) {
      ids.add(payload.id)
    } else if ('repos' in payload) {
      collectRepoIds(payload.repos, ids)
    }
  }
}

function projectName(
  intent: ProfileProjectMoveIntent,
  source?: ProfileMoveRefusalSource
): string | undefined {
  if (!source || intent.sourceProfileId !== source.profileId) {
    return undefined
  }
  const sourceAfter = new Set<string>()
  const targetAfter = new Set<string>()
  try {
    if (intent.version === 2) {
      for (const replacement of intent.source.replacements) {
        if (replacement.payload) {
          collectRepoIds(JSON.parse(replacement.payload), sourceAfter)
        }
      }
      for (const replacement of intent.target.replacements) {
        if (replacement.payload) {
          collectRepoIds(JSON.parse(replacement.payload), targetAfter)
        }
      }
    } else {
      collectRepoIds(JSON.parse(intent.sourceAfterJson), sourceAfter)
      collectRepoIds(JSON.parse(intent.targetAfterJson), targetAfter)
    }
  } catch {
    // A legacy label is optional: malformed diagnostic payloads must not replace the recovery refusal.
    return undefined
  }
  let matched = false
  let name: string | undefined
  for (const repo of source.repos) {
    if (!targetAfter.has(repo.id) || sourceAfter.has(repo.id)) {
      continue
    }
    if (matched) {
      return undefined
    }
    matched = true
    name = repo.displayName.trim().slice(0, 160) || undefined
  }
  return name
}

export class ProfileMoveRecoveryRefusal extends Error {
  readonly projectName: string | undefined

  constructor(intent: ProfileProjectMoveIntent, source?: ProfileMoveRefusalSource) {
    super('profile_move_recovery_requires_source_maintenance')
    this.projectName = projectName(intent, source)
  }
}
