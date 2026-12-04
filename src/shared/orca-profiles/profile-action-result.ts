/** Current browser admission pause state; recovery does not require a renderer reload. */
export const ORCA_PROFILE_BROWSER_PAUSED_CHANGED_CHANNEL = 'orcaProfiles:browserPausedChanged'

export type OrcaProfileBlockerPage = { id: string; title: string }

export type OrcaProfileRefusal = {
  status: 'refused'
  code: string
  pages?: OrcaProfileBlockerPage[]
  projectName?: string
  browserPaused?: boolean
}

export type OrcaProfileSwitchProgress = {
  requestId: string
  operationId?: string
  profileId: string
  name: string
  phase:
    | 'saving'
    | 'browser'
    | 'browser-retiring'
    | 'opening'
    | 'canceling'
    | 'restoring'
    | 'recovery'
  canCancel: boolean
  startedAt: number
}

export type ProfileActionResult<T> = T | OrcaProfileRefusal

export type ResolveProfileBrowserBlockerResult =
  | { status: 'shown' | 'closed'; pageId: string; worktreeId: string | null }
  | OrcaProfileRefusal

export type SwitchOrcaProfileResult =
  | { status: 'already-active' | 'relaunching' | 'switched' }
  | OrcaProfileRefusal
