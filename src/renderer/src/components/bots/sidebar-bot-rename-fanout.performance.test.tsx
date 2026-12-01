// @vitest-environment happy-dom
// Guards the ThinkBook worktree-switch incident: rename handoff must not invalidate every bot row.
import React, { type ComponentProps } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { mascotAvatar } from '../../../../shared/bot-avatar'
import type { Bot } from '../../../../shared/bot-types'
import { getLineageGroupKey } from '../../../../shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from './SidebarBotsSection'
import type * as BotRowModule from './BotRow'
import { TooltipProvider } from '@/components/ui/tooltip'

const counts = vi.hoisted(() => ({ rows: 0 }))
vi.mock('./BotRow', async (importOriginal) => {
  const actual = await importOriginal<typeof BotRowModule>()
  return {
    ...actual,
    BotRow: React.memo(function CountedRow(props: ComponentProps<typeof actual.BotRow>) {
      counts.rows++
      return <actual.BotRow {...props} />
    })
  }
})
const bot: Bot = {
  id: 'builder',
  name: 'Builder',
  hostId: 'local',
  folder: 'builder',
  folderWorkspaceId: 'fw-builder',
  agent: 'claude',
  avatar: mascotAvatar('F1'),
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'home',
  sidebarOrder: 0,
  createdAt: 1,
  updatedAt: 1
}
const noop = (): void => {}
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})
it('does not render an inactive bot row when the active worktree changes', () => {
  vi.stubGlobal('api', {})
  stubBots([bot])
  useAppStore.setState({
    folderWorkspaces: [makeFolderWorkspace({ id: bot.folderWorkspaceId })],
    collapsedGroups: new Set([getLineageGroupKey(folderWorkspaceKey(bot.folderWorkspaceId))])
  })
  render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <SidebarBotsSection onOpenBot={noop} />
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
  counts.rows = 0
  act(() => useAppStore.setState({ activeWorktreeId: 'repo::/other' }))
  expect(counts.rows).toBe(0)
})
