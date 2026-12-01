// @vitest-environment happy-dom
// Guards the worktree-switch incident: updating one chat tab must not render every attention bridge.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { StructuredAgentSessionAttentionBridge } from './StructuredAgentSessionAttentionBridge'

const { store, renders } = await vi.hoisted(async () => {
  // The mock factory runs before static imports initialize.
  const { create } = await import('zustand')
  return {
    store: create<{ unifiedTabsByWorktree: Record<string, Tab[]>; owner: string }>(() => ({
      unifiedTabsByWorktree: {},
      owner: 'unavailable'
    })),
    renders: { count: 0 }
  }
})
vi.mock('@/store', () => ({
  useAppStore: Object.assign(
    function useAppStore<T>(
      selector: (state: { unifiedTabsByWorktree: Record<string, Tab[]>; owner: string }) => T
    ): T {
      const value = store(selector)
      if (typeof value === 'string') {
        renders.count++
      }
      return value
    },
    { getState: store.getState }
  )
}))
vi.mock('@/runtime/native-chat/session-ownership/structured-agent-session-owner', () => ({
  structuredAgentSessionOwnerForTab: (state: { owner: string }) => state.owner,
  structuredAgentSessionTargetForHost: () => null
}))
vi.mock('../../../bots/bot-background-sessions', () => {
  const tabs: Tab[] = []
  return {
    readBotBackgroundSessionTabs: () => tabs,
    subscribeBotBackgroundSessionTabs: () => () => {}
  }
})
vi.mock('@/attention/agent-subject-read-actions', () => ({}))
vi.mock('../structured/read/structured-agent-session-read-owner-registry', () => ({}))
vi.mock('@/runtime/native-chat/status/structured-agent-session-turn-completion-feed', () => ({}))
vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', () => ({}))
vi.mock(
  '@/runtime/native-chat/attention/structured-agent-session-attention-acknowledgment',
  () => ({})
)
vi.mock('./structured-attention-dispatch', () => ({}))

const first: Tab = {
  id: 'one',
  worktreeId: 'workspace',
  groupId: 'group',
  contentType: 'agent-session',
  entityId: 'chat-one',
  agentSessionAgent: 'claude',
  customLabel: null,
  color: null,
  label: 'First',
  sortOrder: 0,
  createdAt: 0,
  lastFocusedAt: 0
}
const second: Tab = { ...first, id: 'two', entityId: 'chat-two', label: 'Second', sortOrder: 1 }

afterEach(cleanup)

it('renders only the changed tab while preserving owner subscriptions', () => {
  store.setState({ unifiedTabsByWorktree: { workspace: [first, second] }, owner: 'unavailable' })
  renders.count = 0
  render(<StructuredAgentSessionAttentionBridge />)
  expect(renders.count).toBe(2)
  act(() =>
    store.setState({
      unifiedTabsByWorktree: { workspace: [{ ...first, lastFocusedAt: 1 }, second] }
    })
  )
  expect(renders.count).toBe(3)
  act(() => store.setState({ owner: 'changed' }))
  expect(renders.count).toBe(5)
})
