// @vitest-environment happy-dom
// Guards the ThinkBook worktree-switch incident: closed create menus must not fan out on focus changes.
import React from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useTabBarCreateMenuController } from './use-tab-bar-create-menu-controller'
import type { TabBarCreateMenuController } from './tab-bar-create-menu-contract'
import { useAppStore } from '@/store'
import type { WindowsTerminalCapabilities } from '@/runtime/hosts/capabilities/windows-terminal-capabilities'

let renders = 0
const Menu = React.memo(function Menu({ controller }: { controller: TabBarCreateMenuController }) {
  renders++
  return <span>{controller.showStaticCreateMenuItems ? 'static' : 'filtered'}</span>
})
const noop = (): void => {}
const detectionTarget = { kind: 'local' } satisfies NonNullable<
  Parameters<typeof useTabBarCreateMenuController>[0]['agentDetectionTarget']
>
const capabilities: WindowsTerminalCapabilities = {
  gitBashAvailable: false,
  wslAvailable: false,
  wslDistros: [],
  pwshAvailable: false,
  isLoading: false,
  hostPlatform: 'linux'
}
function Harness({ focused }: { focused: boolean }): React.JSX.Element {
  const controller = useTabBarCreateMenuController({
    worktreeId: 'repo::/hidden',
    resolvedGroupId: 'group',
    terminalOnly: false,
    mobileEmulatorEnabled: false,
    managedBrowserCreationEnabled: false,
    mobileEmulatorCreationEnabled: false,
    workspaceHasSimulatorTab: false,
    showWindowsShellMenu: false,
    projectRuntimeShellMenuMode: null,
    defaultWindowsShell: '',
    defaultWindowsPowerShellImplementation: 'auto',
    agentDetectionTarget: detectionTarget,
    windowsTerminalCapabilities: capabilities,
    onNewTerminalTab: noop,
    onNewBrowserTab: noop
  })
  return (
    <div data-focused={focused}>
      <Menu controller={controller} />
    </div>
  )
}
afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})
it('keeps the closed menu projection stable across worktree focus updates', () => {
  useAppStore.setState({ detectedAgentIds: [] })
  renders = 0
  const view = render(<Harness focused={false} />)
  renders = 0
  view.rerender(<Harness focused />)
  act(() => useAppStore.setState({ activeWorktreeId: 'repo::/hidden' }))
  act(() => useAppStore.setState({ activeWorktreeId: 'repo::/other' }))
  expect(renders).toBe(0)
})
