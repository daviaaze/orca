// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { getEffectiveLayoutForWorktree } from '../workspace-mounting/split-group-mount'
import type { TerminalController } from './use-terminal-controller'
import type * as QuickCommandPresence from '../../tab-bar/quick-commands/quick-command-editor-presence'

const surfaceRenders = new Map<string, number>()

vi.mock('@/components/terminal-pane/TerminalPane', () => ({
  default: ({ tabId }: { tabId: string }) => <div data-test-terminal={tabId} />
}))
vi.mock('@/components/tab-group/TabGroupSplitLayout', () => ({
  default: () => null
}))
vi.mock(
  '@/components/tab-bar/quick-commands/quick-command-editor-presence',
  async (importOriginal) => {
    const actual = await importOriginal<typeof QuickCommandPresence>()
    return {
      ...actual,
      useIsQuickCommandEditorOpen: (worktreeId: string) => {
        surfaceRenders.set(worktreeId, (surfaceRenders.get(worktreeId) ?? 0) + 1)
        return actual.useIsQuickCommandEditorOpen(worktreeId)
      }
    }
  }
)

import { TerminalSplitWorkspaceSurfaces } from './TerminalSplitWorkspaceSurfaces'

const ids = ['worktree-a', 'worktree-b', 'worktree-hidden']
const workspaceSurfaces = ids.map((id) => ({ id, path: `/tmp/${id}` }))
const mountedWorktreeIdsRef = { current: new Set(ids) }
const measurableBackgroundWorktreeIdsRef = { current: new Set<string>() }
const prewarmLeasesRef: TerminalController['prewarmLeasesRef'] = { current: new Map() }
const backgroundMountTabIdsByWorktreeRef: TerminalController['backgroundMountTabIdsByWorktreeRef'] =
  {
    current: new Map()
  }
const activationDeferredMountTabIdsByWorktreeRef: TerminalController['activationDeferredMountTabIdsByWorktreeRef'] =
  {
    current: new Map()
  }
const emptyIds = new Set<string>()
const activityTerminalPortals: TerminalController['activityTerminalPortals'] = []

function Harness(): React.JSX.Element {
  const renderedActiveWorktreeId = useAppStore((state) => state.activeWorktreeId)
  const layoutByWorktree = useAppStore((state) => state.layoutByWorktree)
  const groupsByWorktree = useAppStore((state) => state.groupsByWorktree)
  const activeGroupIdByWorktree = useAppStore((state) => state.activeGroupIdByWorktree)
  const effectiveLayout = (id: string) =>
    getEffectiveLayoutForWorktree(id, layoutByWorktree, groupsByWorktree, activeGroupIdByWorktree)
  const controller: ComponentProps<typeof TerminalSplitWorkspaceSurfaces>['controller'] &
    Pick<TerminalController, 'getEffectiveLayoutForWorktree'> = {
    renderedActiveWorktreeId,
    layoutByWorktree,
    groupsByWorktree,
    activeGroupIdByWorktree,
    activeView: 'terminal',
    activityTerminalPortals,
    anyMountedWorktreeHasLayout: true,
    effectiveActiveLayout: renderedActiveWorktreeId
      ? effectiveLayout(renderedActiveWorktreeId)
      : undefined,
    effectiveParkedTerminalWorktreeIds: emptyIds,
    forceParkedTerminalWorktreeIds: emptyIds,
    getEffectiveLayoutForWorktree: effectiveLayout,
    mountedWorktreeIdsRef,
    measurableBackgroundWorktreeIdsRef,
    prewarmLeasesRef,
    backgroundMountTabIdsByWorktreeRef,
    activationDeferredMountTabIdsByWorktreeRef,
    startupTerminalTabHold: null,
    workspaceSurfaces
  }
  return <TerminalSplitWorkspaceSurfaces controller={controller} />
}

function seed(persistedLayout: boolean): void {
  const tabsByWorktree: AppState['tabsByWorktree'] = {}
  const unifiedTabsByWorktree: AppState['unifiedTabsByWorktree'] = {}
  const groupsByWorktree: AppState['groupsByWorktree'] = {}
  const layoutByWorktree: AppState['layoutByWorktree'] = {}
  const activeGroupIdByWorktree: AppState['activeGroupIdByWorktree'] = {}
  for (const id of ids) {
    const groupId = `${id}-group`
    const tabId = `${id}-terminal`
    const unifiedId = `${id}-unified`
    tabsByWorktree[id] = [
      {
        id: tabId,
        worktreeId: id,
        ptyId: null,
        title: 'Terminal',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    unifiedTabsByWorktree[id] = [
      {
        id: unifiedId,
        entityId: tabId,
        groupId,
        worktreeId: id,
        contentType: 'terminal',
        label: 'Terminal',
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    groupsByWorktree[id] = [
      { id: groupId, worktreeId: id, activeTabId: unifiedId, tabOrder: [unifiedId] }
    ]
    if (persistedLayout) {
      layoutByWorktree[id] = { type: 'leaf', groupId }
    }
    activeGroupIdByWorktree[id] = groupId
  }
  useAppStore.setState({
    tabsByWorktree,
    unifiedTabsByWorktree,
    groupsByWorktree,
    layoutByWorktree,
    activeGroupIdByWorktree,
    activeWorktreeId: ids[0]
  })
}

afterEach(() => {
  cleanup()
  surfaceRenders.clear()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it.each([true, false])(
  'leaves hidden surfaces idle and retains overlay nodes (persisted layout: %s)',
  (persistedLayout) => {
    seed(persistedLayout)
    const { container, rerender } = render(<Harness />)
    const surfaces = [...container.querySelectorAll('[data-workspace-surface-id]')]
    const overlays = [...container.querySelectorAll('[data-terminal-overlay-tab-id]')]
    expect(overlays).toHaveLength(ids.length)
    surfaceRenders.clear()

    for (const id of [ids[1], ids[0], ids[1]]) {
      act(() => useAppStore.setState({ activeWorktreeId: id }))
    }
    rerender(<Harness />)

    expect(surfaceRenders.get(ids[2]) ?? 0).toBe(0)
    expect(container.querySelectorAll('[data-workspace-surface-id]')).toHaveLength(surfaces.length)
    expect(container.querySelectorAll('[data-terminal-overlay-tab-id]')).toHaveLength(
      overlays.length
    )
    for (const [index, node] of [
      ...container.querySelectorAll('[data-workspace-surface-id]')
    ].entries()) {
      expect(node).toBe(surfaces[index])
    }
    for (const [index, node] of [
      ...container.querySelectorAll('[data-terminal-overlay-tab-id]')
    ].entries()) {
      expect(node).toBe(overlays[index])
    }
  }
)
