// @vitest-environment happy-dom
// Fork incident 39703b4aa: changing selection rebuilt every folder card's review projection.

import React, { Profiler } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type * as CardSurface from './worktree-card-surface'
import {
  renderFolderWorkspaceOption,
  type FolderWorkspaceRowContext
} from '../../worktree-list/rows/folder-row'
import type { FolderWorkspaceItemRow } from '../../worktree-list/listing/renderable-rows'
import { WORKTREE_ROW_DRAG_INITIAL_STATE } from '../../worktree-list/drag/row-state'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'

const renders = vi.hoisted(() => new Map<string, number>())

vi.mock('./worktree-card-surface', async (importOriginal) => {
  const original = await importOriginal<typeof CardSurface>()
  return {
    ...original,
    WorktreeCardSurface: (props: Parameters<typeof original.WorktreeCardSurface>[0]) => (
      <Profiler
        id={props.card.worktree.id}
        onRender={(id) => renders.set(id, (renders.get(id) ?? 0) + 1)}
      >
        <original.WorktreeCardSurface {...props} />
      </Profiler>
    )
  }
})

const declineConfirmation = async (): Promise<boolean> => false

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-01T00:00:00Z') })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  renders.clear()
  vi.useRealTimers()
})

it('re-renders only the selected folder cards when the active workspace switches', () => {
  const projectGroup: FolderWorkspaceItemRow['projectGroup'] = {
    id: 'folders',
    name: 'Folders',
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1
  }
  const rows: FolderWorkspaceItemRow[] = [0, 1, 2, 3].map((index) => ({
    type: 'folder-workspace',
    key: `folder-${index}`,
    folderWorkspace: {
      id: `folder-${index}`,
      projectGroupId: projectGroup.id,
      name: `Folder ${index}`,
      folderPath: `/tmp/folder-${index}`,
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: index,
      lastActivityAt: 1,
      createdAt: 1,
      updatedAt: 1
    },
    projectGroup,
    depth: 0,
    groupDepth: 0
  }))
  const firstId = folderWorkspaceKey(rows[0].folderWorkspace.id)
  const secondId = folderWorkspaceKey(rows[1].folderWorkspace.id)
  useAppStore.setState({
    folderWorkspaces: rows.map((row) => row.folderWorkspace),
    projectGroups: [projectGroup],
    activeWorktreeId: firstId
  })
  const context: FolderWorkspaceRowContext = {
    groupBy: 'none',
    newCardStyle: true,
    settings: useAppStore.getState().settings,
    activeWorktreeId: firstId,
    activeWorkspaceExecutionHostId: null,
    currentWorktreeId: firstId,
    selectedWorktreeIds: new Set(),
    repoMap: new Map(),
    worktreeMap: new Map(),
    childrenByParentIdentity: new Map(),
    prCache: null,
    hostedReviewCache: null,
    getCachedFolderWorkspacePathStatus: () => null,
    onSelectionGesture: () => false,
    onContextMenuSelect: (_event, worktree) => [worktree],
    onImmediateActivate: () => {},
    onRowClickCapture: () => {},
    onRowPointerDown: () => {},
    worktreeDragState: WORKTREE_ROW_DRAG_INITIAL_STATE,
    nativeLineageDropTargetIdentity: null
  }
  function List(): React.JSX.Element {
    const activeWorktreeId = useAppStore((state) => state.activeWorktreeId)
    return (
      <>
        {rows.map((row) =>
          renderFolderWorkspaceOption({
            ctx: { ...context, activeWorktreeId, currentWorktreeId: activeWorktreeId },
            row
          })
        )}
      </>
    )
  }
  render(
    <ConfirmationDialogContext.Provider value={declineConfirmation}>
      <TooltipProvider>
        <List />
      </TooltipProvider>
    </ConfirmationDialogContext.Provider>
  )
  renders.clear()
  act(() => useAppStore.setState({ activeWorktreeId: secondId }))
  expect([...renders.keys()].sort()).toEqual(['folder:folder-0', 'folder:folder-1'])
})
