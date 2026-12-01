// @vitest-environment happy-dom
// Guards the ThinkBook worktree-switch fanout incident: unchanged cards and titles must not render.
import React, { type ComponentProps } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { makeRepo, makeWorktree } from '../../../worktree-jump/worktree-jump-palette-test-fixtures'
import { planSidebarRows } from '../../../../../../shared/sidebar-list/sidebar-row-plan'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { useSidebarWorktreeSelection } from '../navigation/use-selection'
import { renderWorktreeItemRow, type WorktreeItemRowContext } from './item-row'
import WorktreeCard from '../../workspace-card/surface/WorktreeCard'
import type * as CardSurfaceModule from '../../workspace-card/surface/worktree-card-surface'
import type * as TitleModule from '../../workspace-card/identity/WorktreeTitleInlineRename'

const counts = vi.hoisted(() => ({ cards: new Map<string, number>(), titles: 0 }))

vi.mock('../../workspace-card/surface/worktree-card-surface', async (importOriginal) => {
  const actual = await importOriginal<typeof CardSurfaceModule>()
  return {
    ...actual,
    WorktreeCardSurface: React.memo(function CountedSurface(
      props: ComponentProps<typeof actual.WorktreeCardSurface>
    ) {
      const id = props.card.worktree.id
      counts.cards.set(id, (counts.cards.get(id) ?? 0) + 1)
      return <actual.WorktreeCardSurface {...props} />
    })
  }
})

vi.mock('../../workspace-card/identity/WorktreeTitleInlineRename', async (importOriginal) => {
  const actual = await importOriginal<typeof TitleModule>()
  return {
    ...actual,
    WorktreeTitleInlineRename: React.memo(function CountedTitle(
      props: ComponentProps<typeof actual.WorktreeTitleInlineRename>
    ) {
      counts.titles += 1
      return <actual.WorktreeTitleInlineRename {...props} />
    })
  }
})

const repo = makeRepo()
const root = makeWorktree('repo-1::/root', 'root')
const child = makeWorktree('repo-1::/child', 'child')
const other = makeWorktree('repo-1::/other', 'other')
const noop = (): void => {}
const toggle = (): (() => void) => noop
const frame = {
  parent: null,
  root: 0,
  end: 0,
  left: 0,
  right: 0,
  contentIndent: 0,
  before: 0,
  after: 0,
  closing: 0,
  guides: null
}
const baseContext: WorktreeItemRowContext = {
  settings: useAppStore.getState().settings,
  groupBy: 'none',
  groupKeyByRowKey: new Map(),
  groupIndexByRowKey: new Map(),
  agentSendTargetWorktreeId: null,
  worktreeDragState: {
    draggingWorktreeId: null,
    sourceGroupKey: null,
    dropIndex: null,
    dropIndicatorY: null,
    previewOffsetsByWorktreeId: new Map(),
    pointerY: null,
    lineageDropTargetIdentity: null
  },
  nativeLineageDropTargetIdentity: null,
  activeWorktreeId: null,
  activeWorkspaceExecutionHostId: null,
  currentWorktreeId: null,
  highlightedRevealRowKey: null,
  selectedWorktreeIds: new Set(),
  selectedWorktrees: [],
  getActiveSurfaceVariant: () => 'primary',
  getLineageToggleHandler: toggle,
  onSelectionGesture: () => false,
  onContextMenuSelect: () => [],
  onImmediateActivate: noop,
  onRowClickCapture: noop,
  onRowPointerDown: noop,
  onCardDragStart: noop,
  onCardDragEnd: noop
}

function plan(worktrees: Worktree[]) {
  return planSidebarRows({
    groupBy: 'none',
    sortBy: 'name',
    worktrees,
    repoMap: new Map([[repo.id, repo]]),
    prGroupOf: () => 'in-progress',
    workspaceStatuses: [],
    projectOrderBy: 'manual',
    lineageById: {},
    lineageParentIdentities: new Map([
      [getWorktreeHostIdentity(child), getWorktreeHostIdentity(root)]
    ]),
    worktreeMap: new Map(worktrees.map((worktree) => [worktree.id, worktree])),
    nestLineage: true,
    projectGroups: [],
    placeholderRepoIds: new Set(),
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map(),
    pendingCreations: [],
    folderWorkspaces: [],
    defaultHostId: 'local',
    pinnedDisplayPolicy: 'duplicate-in-groups',
    filterRepoIds: []
  })
}

function Sidebar({ rows }: { rows: HostSectionRow[] }): React.JSX.Element {
  const selection = useSidebarWorktreeSelection({
    sectionRows: rows,
    pinnedDisplayPolicy: 'duplicate-in-groups',
    active: { worktreeId: null, hostId: null }
  })
  const ctx = {
    ...baseContext,
    selectedWorktreeIds: selection.selectedWorktreeIds,
    selectedWorktrees: selection.selectedWorktrees,
    onSelectionGesture: selection.updateSelectionForGesture,
    onContextMenuSelect: selection.selectForContextMenu
  }
  return (
    <TooltipProvider>
      {rows.map((row) => (row.type === 'item' ? renderWorktreeItemRow(ctx, row, frame) : null))}
    </TooltipProvider>
  )
}

afterEach(() => {
  cleanup()
  counts.cards.clear()
  counts.titles = 0
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('keeps unchanged cards out of row rebuilds and selection changes', () => {
  const worktrees = [root, child, other]
  useAppStore.setState({ repos: [repo], worktreesByRepo: { [repo.id]: worktrees } })
  const rowPlan = plan(worktrees)
  const view = render(<Sidebar rows={rowPlan.render(new Set())} />)
  counts.cards.clear()

  view.rerender(<Sidebar rows={rowPlan.render(new Set())} />)
  expect([...counts.cards]).toEqual([])

  view.rerender(<Sidebar rows={plan(worktrees).render(new Set())} />)
  expect([...counts.cards]).toEqual([])

  const rootCard = view.container.querySelector('[data-worktree-id="repo-1::/root"]')
  if (!(rootCard instanceof HTMLElement)) {
    throw new Error('Missing root card')
  }
  fireEvent.click(rootCard, { ctrlKey: true })
  expect([...counts.cards]).toEqual([[root.id, 1]])
  counts.cards.clear()

  const otherCard = view.container.querySelector('[data-worktree-id="repo-1::/other"]')
  if (!(otherCard instanceof HTMLElement)) {
    throw new Error('Missing other card')
  }
  fireEvent.click(otherCard, { ctrlKey: true })
  expect([...counts.cards.keys()].sort()).toEqual([other.id, root.id].sort())
  expect(view.container.querySelectorAll('[role="option"][aria-selected="true"]')).toHaveLength(2)
})

it('does not render an unchanged title when its card becomes active', () => {
  useAppStore.setState({ repos: [repo], worktreesByRepo: { [repo.id]: [root] } })
  const view = render(
    <TooltipProvider>
      <WorktreeCard worktree={root} repo={repo} isActive={false} />
    </TooltipProvider>
  )
  counts.titles = 0
  view.rerender(
    <TooltipProvider>
      <WorktreeCard worktree={root} repo={repo} isActive />
    </TooltipProvider>
  )
  expect(counts.titles).toBe(0)

  act(() => useAppStore.getState().setRenamingWorktreeId(root.id))
  expect(useAppStore.getState().renamingWorktreeId).toBeNull()
})
