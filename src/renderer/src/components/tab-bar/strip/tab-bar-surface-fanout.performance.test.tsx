// @vitest-environment happy-dom
// Guards the worktree-switch incident: menu updates must not invalidate the scrolling strip.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import TabBar from '../TabBar'
import type { TabBarProps } from '../tab-bar-props'
import type { TabBarRuntimeModel } from '../model/use-tab-bar-runtime-model'
import type { TabBarCreateMenuController } from '../create-menu/tab-bar-create-menu-contract'

const { stripRenders, menuQuery } = await vi.hoisted(async () => {
  // The mock factory runs before static imports initialize.
  const { create } = await import('zustand')
  return { stripRenders: { count: 0 }, menuQuery: create(() => ({ queried: false })) }
})
vi.mock('./WindowedTabStrip', async () => {
  // The mock factory runs before static imports initialize.
  const { memo } = await import('react')
  return {
    WindowedTabStrip: memo(function Strip() {
      stripRenders.count++
      return null
    })
  }
})
vi.mock('../model/tab-bar-item-surface', () => ({ renderTabBarItems: () => [] }))
vi.mock('../browser-tabs/ClientHostedBrowserTabRows', () => ({ default: () => null }))
vi.mock('../model/use-tab-bar-runtime-model', () => ({
  useTabBarRuntimeModel: () => source.runtime
}))
vi.mock('../create-menu/use-tab-bar-create-menu-controller', () => ({
  useTabBarCreateMenuController: () => {
    const queried = menuQuery((state) => state.queried)
    return { ...source.createMenu, showStaticCreateMenuItems: !queried }
  }
}))
vi.mock('../create-menu/use-plugin-new-file-menu-options', () => ({
  usePluginNewFileMenuOptions: () => ({
    menuOptions: source.createMenu.createMenuOptions,
    onSelectMenuOption: source.createMenu.handleSelectCreateMenuOption
  })
}))
vi.mock('../model/use-tab-bar-item-projection', () => ({
  useTabBarItemProjection: () => source.itemProjection
}))
vi.mock('../model/use-tab-bar-item-actions', () => ({
  useTabBarItemActions: () => source.itemActions
}))
vi.mock('./tab-strip-overflow-navigation', () => ({
  useTabStripOverflowNavigation: () => source.tabStripNavigation
}))
vi.mock('./tab-strip-drag-scroll', () => ({
  useTabStripDragScrollHandlers: () => source.tabStripDragScroll
}))
vi.mock('./tab-strip-scroll-memory', () => ({ useTabStripScrollMemory: () => {} }))
vi.mock('@/runtime/browser/client-hosting/client-hosted-browser-row-state', () => ({
  useActiveClientHostedBrowserRowId: () => source.activeClientHostedBrowserRowId
}))
vi.mock('../../editor/file-drop/use-editor-group-file-drop-owner', () => ({
  useEditorGroupFileDropOwner: () => noop
}))
vi.mock('../../bots/bot-workspace', () => ({
  useBotGroupForWorkspace: () => null,
  findBotByWorkspace: () => null,
  useHostlessChatsAreLocal: () => false
}))
vi.mock('@/lib/bot-catalog', () => {
  const bots: never[] = []
  return { useBots: () => bots, useBotsEnabled: () => false }
})

const noop = () => {}
const source = {
  props: {
    tabs: [],
    activeTabId: null,
    worktreeId: 'workspace',
    expandedPaneByTabId: {},
    onActivate: noop,
    onClose: noop,
    onCloseOthers: noop,
    onCloseToRight: noop,
    onCloseToLeft: noop,
    onNewTerminalTab: noop,
    onNewBrowserTab: noop,
    onSetCustomTitle: noop,
    onSetTabColor: noop,
    onTogglePaneExpand: noop
  } satisfies TabBarProps,
  runtime: {
    generatedTabTitlesEnabled: false,
    mobileEmulatorEnabled: false,
    showMobileEmulatorIntroCallout: false,
    unifiedTabs: [],
    pinTab: noop,
    unpinTab: noop,
    defaultWindowsShell: '',
    agentDetectionTarget: undefined,
    defaultWindowsPowerShellImplementation: 'auto',
    windowsTerminalCapabilities: {
      gitBashAvailable: false,
      wslAvailable: false,
      wslDistros: [],
      pwshAvailable: false,
      isLoading: false,
      hostPlatform: 'linux'
    },
    showWindowsShellMenu: false,
    projectRuntimeShellMenuMode: null,
    resolvedGroupId: 'group',
    statusByRelativePath: new Map(),
    unifiedTabByVisibleId: new Map(),
    workspaceHasSimulatorTab: false,
    toggleTabViewMode: noop,
    tabAgentTypesByTabId: {},
    nativeChatTabWideFallbackUnsafeTabsById: {},
    nativeChatTranscriptIsLocalReadable: true,
    managedBrowserCreationEnabled: false,
    mobileEmulatorCreationEnabled: false
  } satisfies TabBarRuntimeModel,
  createMenu: {
    agentMenu: { state: 'loading', placeholderCount: 2 },
    agentPickerInventory: {
      getSnapshot: () => [],
      subscribe: () => noop
    },
    selectPickerAgent: noop,
    launchAgentRow: () => false,
    newTabMenuOpen: false,
    setNewTabMenuOpen: noop,
    setCreateMenuQuery: noop,
    createMenuOptions: [],
    windowsShellEntries: undefined,
    handleSelectCreateMenuOption: noop,
    launchAgentFromNewTabEntry: () => false,
    runPendingNewTabMenuFocusAfterClose: noop,
    clearPendingNewTabMenuFocusOnUnmount: noop,
    queueNewActiveTerminalFocusAfterNewTabMenuClose: noop,
    queueTerminalTabFocusAfterNewTabMenuClose: noop,
    queueFocusAfterNewTabMenuClose: noop,
    showStaticCreateMenuItems: true
  } satisfies TabBarCreateMenuController,
  itemProjection: {
    orderedItems: [],
    sortableIds: [],
    dropIndicatorByVisibleId: new Map(),
    hoveredInsertion: null,
    activeVisibleTabId: null,
    activeUnifiedTabId: null,
    tabStripLayoutKey: ''
  },
  tabStripNavigation: {
    tabStripRef: { current: null },
    tabStripOverflowState: { hasOverflow: false, canScrollStart: false, canScrollEnd: false },
    scrollTabStrip: noop,
    subscribeToStripResize: () => noop
  },
  tabStripDragScroll: {
    isTabDragActive: false,
    onDragScrollStartEnter: noop,
    onDragScrollEndEnter: noop,
    onDragScrollLeave: noop
  },
  activeClientHostedBrowserRowId: null,
  itemActions: {
    activateTerminal: noop,
    activateFile: noop,
    activateBrowserTab: noop,
    activateAgentSession: noop,
    close: noop,
    closeFile: noop,
    closeBrowserTab: noop,
    closeOthers: noop,
    closeToRight: noop,
    closeToLeft: noop,
    closeSplitPane: noop,
    closeAllFiles: noop,
    setCustomTitle: noop,
    setTabColor: noop,
    togglePaneExpand: noop,
    duplicateBrowserTab: noop,
    makePreviewFilePermanent: noop,
    togglePinned: noop,
    toggleViewMode: noop
  }
}

afterEach(cleanup)

it('keeps renderStrip stable when menu query or group focus changes', () => {
  stripRenders.count = 0
  menuQuery.setState({ queried: false })
  const view = render(<TabBar {...source.props} isFocused={false} />)
  act(() => menuQuery.setState({ queried: true }))
  expect(stripRenders.count).toBe(1)
  view.rerender(<TabBar {...source.props} isFocused />)
  expect(stripRenders.count).toBe(1)
  view.rerender(<TabBar {...source.props} isFocused onCloseSplitPane={() => {}} />)
  expect(stripRenders.count).toBe(2)
  view.rerender(<TabBar {...source.props} isFocused onCloseSplitPane={() => {}} />)
  expect(stripRenders.count).toBe(2)
})
