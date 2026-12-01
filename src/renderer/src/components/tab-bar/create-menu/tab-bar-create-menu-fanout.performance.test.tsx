// @vitest-environment happy-dom
// Guards the worktree-switch incident: unchanged menu inputs must not repaint every retained strip.
import { act, cleanup, render } from '@testing-library/react'
import { memo } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useTabBarCreateMenuController } from './use-tab-bar-create-menu-controller'
import type { TabBarCreateMenuController } from './tab-bar-create-menu-contract'

vi.mock('../../agent/launch-menu/use-new-tab-agent-menu-rows', () => {
  const model = { state: 'loading', placeholderCount: 2 }
  return { useNewTabAgentMenuRows: () => model }
})
vi.mock('../../agent/use-agent-launch-picker-inventory', () => {
  const source = { getSnapshot: () => [], subscribe: () => () => {} }
  return { useAgentLaunchPickerInventorySource: () => source }
})
vi.mock('../../../store/index', () => ({
  useAppStore: { getState: () => ({ activeTabId: 'old', activeTabType: 'terminal' }) }
}))
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ activeTabId: 'old', activeTabType: 'terminal' }) }
}))
vi.mock('@/components/terminal-pane/input/focus/focus-terminal-tab-surface', () => ({
  focusTerminalTabSurface: () => {}
}))
vi.mock('@/components/native-chat/composer/focus/native-chat-composer-focus-intent', () => ({
  requestNativeChatComposerFocus: () => {},
  captureNativeChatComposerFocusIntent: () => null
}))
vi.mock('@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab', () => ({
  launchAgentInNewTabWithOutcome: () => false
}))
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeStatuses: () => new Map()
}))
vi.mock('../../agent/launch-menu/agent-menu-launch-facts', () => ({
  readAgentMenuTerminalPending: () => false
}))

const source: Parameters<typeof useTabBarCreateMenuController>[0] = {
  worktreeId: 'workspace',
  resolvedGroupId: 'group',
  terminalOnly: false,
  mobileEmulatorEnabled: false,
  managedBrowserCreationEnabled: false,
  mobileEmulatorCreationEnabled: false,
  workspaceHasSimulatorTab: false,
  showWindowsShellMenu: false,
  projectRuntimeShellMenuMode: null,
  defaultWindowsShell: 'powershell.exe',
  defaultWindowsPowerShellImplementation: 'auto',
  agentDetectionTarget: undefined,
  windowsTerminalCapabilities: {
    gitBashAvailable: false,
    wslAvailable: false,
    wslDistros: [],
    pwshAvailable: false,
    isLoading: false,
    hostPlatform: 'linux'
  },
  onNewTerminalTab: () => {},
  onNewBrowserTab: () => {}
}

afterEach(cleanup)

it('keeps the create-menu consumer cached across unrelated parent renders', () => {
  let renders = 0
  let menu: TabBarCreateMenuController | undefined
  const Consumer = memo(function Consumer({ value }: { value: TabBarCreateMenuController }) {
    renders++
    menu = value
    return null
  })
  function Harness({ onNewBrowserTab }: { onNewBrowserTab: () => void }) {
    const value = useTabBarCreateMenuController({ ...source, onNewBrowserTab })
    return <Consumer value={value} />
  }
  const first = vi.fn()
  const second = vi.fn()
  const view = render(<Harness onNewBrowserTab={first} />)
  view.rerender(<Harness onNewBrowserTab={first} />)
  expect(renders).toBe(1)
  view.rerender(<Harness onNewBrowserTab={second} />)
  expect(renders).toBe(2)
  act(() =>
    menu?.handleSelectCreateMenuOption({
      id: 'browser',
      kind: 'new-browser',
      label: 'Browser',
      keywords: []
    })
  )
  expect(second).toHaveBeenCalledOnce()
  expect(first).not.toHaveBeenCalled()
})
