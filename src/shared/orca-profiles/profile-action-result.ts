export type OrcaProfileBlockerPage = { id: string; title: string }

export type OrcaProfileRefusal = {
  status: 'refused'
  code: string
  pages?: OrcaProfileBlockerPage[]
  projectName?: string
  browserPaused?: boolean
}

export type OrcaProfileSwitchProgress = {
  profileId: string
  name: string
  phase: 'saving' | 'browser' | 'opening'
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
