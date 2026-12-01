// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useReducer } from 'react'

const probe = vi.hoisted(() => ({
  invalidate: () => {},
  splitLayout: true,
  legacyRenders: { browser: 0, editor: 0 },
  activeBrowserTabId: 'browser-a',
  windowCloseDialogOpen: false,
  renders: { titlebar: 0, dialogs: 0, split: 0 },
  mountedWorktreeIdsRef: { current: new Set(['active']) }
}))

vi.mock('./use-terminal-controller', () => ({
  useTerminalController: () => {
    const [backgroundMountRevision, invalidate] = useReducer((revision: number) => revision + 1, 0)
    probe.invalidate = invalidate
    return {
      renderedActiveWorktreeId: 'active',
      effectiveActiveLayout: probe.splitLayout ? 'active-layout' : null,
      anyMountedWorktreeHasLayout: probe.splitLayout,
      backgroundMountRevision,
      activeBrowserTabId: probe.activeBrowserTabId,
      windowCloseDialogOpen: probe.windowCloseDialogOpen,
      mountedWorktreeIdsRef: probe.mountedWorktreeIdsRef
    }
  }
}))
vi.mock('./TerminalTitlebarTabs', () => ({
  TerminalTitlebarTabs: ({ controller }: { controller: { activeBrowserTabId: string } }) => {
    probe.renders.titlebar++
    return <output data-testid="active-browser">{controller.activeBrowserTabId}</output>
  }
}))
vi.mock('./TerminalWorkspaceDialogs', () => ({
  TerminalWorkspaceDialogs: ({
    controller
  }: {
    controller: { windowCloseDialogOpen: boolean }
  }) => {
    probe.renders.dialogs++
    return <output data-testid="dialog-open">{String(controller.windowCloseDialogOpen)}</output>
  }
}))
vi.mock('./TerminalSplitWorkspaceSurfaces', () => ({
  TerminalSplitWorkspaceSurfaces: () => {
    probe.renders.split++
    return (
      <output data-testid="mounted">{[...probe.mountedWorktreeIdsRef.current].join(',')}</output>
    )
  }
}))
vi.mock('./TerminalLegacyTerminalPanes', () => ({ TerminalLegacyTerminalPanes: () => null }))
vi.mock('./TerminalLegacyBrowserPanes', () => ({
  TerminalLegacyBrowserPanes: () => {
    probe.legacyRenders.browser++
    return null
  }
}))
vi.mock('./TerminalLegacyEditorSurface', () => ({
  TerminalLegacyEditorSurface: () => {
    probe.legacyRenders.editor++
    return null
  }
}))
vi.mock('../../editor/autosave/EditorAutosaveController', () => ({ default: () => null }))
vi.mock('../../wsl-host-stopped/WslHostStoppedWorkspaceNotice', () => ({
  WslHostStoppedWorkspaceNotice: () => null
}))
vi.mock('../../browser-pane/host-guest/retention/browser-guest-paint-retention', () => ({
  useAnyBrowserGuestNeedsPaint: () => false
}))

import Terminal from './Terminal'
import { TerminalLegacyWorkspaceSurface } from './TerminalLegacyWorkspaceSurface'
import { useTerminalController } from './use-terminal-controller'

function LegacyHarness(): React.JSX.Element | null {
  return <TerminalLegacyWorkspaceSurface controller={useTerminalController()} />
}

afterEach(() => {
  cleanup()
  probe.splitLayout = true
  probe.legacyRenders = { browser: 0, editor: 0 }
  probe.activeBrowserTabId = 'browser-a'
  probe.windowCloseDialogOpen = false
  probe.renders = { titlebar: 0, dialogs: 0, split: 0 }
  probe.mountedWorktreeIdsRef.current = new Set(['active'])
})

// Guards the controller fanout found in the worktree-switch React commit probe.
it('keeps active consumers idle during hidden mount revisions while rendering mount changes', () => {
  const view = render(<Terminal />)
  for (const stage of ['mount', 'layout', 'warm', 'release']) {
    act(() => {
      probe.mountedWorktreeIdsRef.current.add(stage)
      probe.invalidate()
    })
  }
  expect(probe.renders).toEqual({ titlebar: 1, dialogs: 1, split: 5 })
  expect(view.getByTestId('mounted').textContent).toBe('active,mount,layout,warm,release')

  act(() => {
    probe.activeBrowserTabId = 'browser-b'
    probe.windowCloseDialogOpen = true
    probe.invalidate()
  })
  expect(probe.renders).toEqual({ titlebar: 2, dialogs: 2, split: 6 })
  expect(view.getByTestId('active-browser').textContent).toBe('browser-b')
  expect(view.getByTestId('dialog-open').textContent).toBe('true')
})

it('keeps retained legacy browser and editor surfaces idle during hidden revisions', () => {
  probe.splitLayout = false
  render(<LegacyHarness />)
  expect(probe.legacyRenders).toEqual({ browser: 1, editor: 1 })
  for (const stage of ['mount', 'layout', 'warm', 'release']) {
    act(() => {
      probe.mountedWorktreeIdsRef.current.add(stage)
      probe.invalidate()
    })
  }
  expect(probe.legacyRenders).toEqual({ browser: 1, editor: 1 })
})
