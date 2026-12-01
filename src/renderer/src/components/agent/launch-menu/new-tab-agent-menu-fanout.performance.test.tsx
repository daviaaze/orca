// @vitest-environment happy-dom
// Guards the worktree-switch incident: an unchanged inventory must not repaint all create menus.
import { cleanup, render } from '@testing-library/react'
import { memo } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useNewTabAgentMenuRows } from './use-new-tab-agent-menu-rows'
import type { NewTabAgentMenuModel } from './new-tab-agent-menu-model'

const { preferences } = vi.hoisted(() => {
  const preferences: {
    current: { settings: { defaultTuiAgent?: 'codex' }; pending: boolean; inherited: boolean }
  } = { current: { settings: {}, pending: false, inherited: false } }
  return { preferences }
})

vi.mock('@/store/retained-views/app-state-view', () => {
  const state = { settings: {} }
  const view = { getState: () => state }
  return {
    useAppStateView: () => view,
    useAppStateViewActive: () => true,
    useAppStateValue: (select: (value: typeof state) => unknown) => select(state),
    useAppViewExternalStore: (_subscribe: unknown, read: () => unknown) => read()
  }
})
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => {
  const statuses = new Map()
  return { readRuntimeStatusesForView: () => statuses }
})
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useAppStateValueWithHostStatuses: () => false
}))
vi.mock('./agent-menu-launch-facts', () => {
  const facts = { executionHostId: 'local', hostPlatform: 'linux', checking: false }
  return {
    useAgentMenuLaunchFacts: () => facts,
    createAgentMenuTerminalPendingSelector: () => () => false
  }
})
vi.mock('@/lib/agent-session/launch/routing/agent-launch-route-input', () => {
  const input = { hostCapabilities: [] }
  return { buildRouteInputForStatuses: () => input }
})
vi.mock('@/lib/agent-session/launch/routing/new-tab-agent-menu-rows', () => ({
  hostChatAnswer: () => 'no-chats'
}))
vi.mock('./use-agent-picker-refused-wake', () => ({ useAgentPickerRefusedWake: () => {} }))
vi.mock('@/runtime/native-chat/agent-catalogs/chat-provider-agents', () => ({
  useHostStructuredAgentsVersion: () => {}
}))
vi.mock('@/runtime/native-chat/session-ownership/structured-agent-session-owner', () => ({
  structuredAgentSessionTargetForHost: () => null
}))
vi.mock('@/runtime/native-chat/agent-catalogs/host-structured-agents', () => ({
  readHostStructuredAgents: () => undefined,
  hostStructuredAgentsCatalogUnlearned: () => false
}))
vi.mock('@/runtime/native-chat/agent-catalogs/use-host-structured-agent-availability', () => ({
  useHostStructuredAgentAvailability: () => null
}))
vi.mock('@/runtime/hosts/capabilities/local-runtime-capabilities', () => {
  const capabilities = { state: 'known', capabilities: [] }
  return {
    readLocalRuntimeCapabilityObservation: () => capabilities,
    subscribeLocalRuntimeCapabilityObservation: () => () => {}
  }
})
vi.mock('@/lib/agent-session/launch/inventory/useDetectedAgents', () => {
  const detection = { detectedIds: [], isLoading: false }
  return { useDetectedAgents: () => detection }
})
vi.mock('@/lib/agent-session/launch/inventory/agent-detection-target-inventory', () => ({
  readDetectedAgentsForTarget: () => null
}))
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program-acquisition', () => ({
  useChatProgramFacts: () => {}
}))
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program', () => ({
  readChatProgram: () => 'unlearned'
}))
vi.mock('@/runtime/agent-launch-settings/use-host-agent-launch-preferences', () => ({
  useHostAgentMenuSettings: () => preferences.current
}))

afterEach(cleanup)

it('keeps an unchanged agent-menu consumer cached', () => {
  let renders = 0
  const Consumer = memo(function Consumer({ model }: { model: NewTabAgentMenuModel }) {
    renders++
    return (
      <span>{model.state === 'settled' ? (model.defaultTuiAgent ?? 'settled') : model.state}</span>
    )
  })
  function Harness() {
    const model = useNewTabAgentMenuRows('workspace', false, undefined)
    return <Consumer model={model} />
  }
  const view = render(<Harness />)
  view.rerender(<Harness />)
  expect(renders).toBe(1)
  preferences.current = { ...preferences.current, settings: { defaultTuiAgent: 'codex' } }
  view.rerender(<Harness />)
  expect(renders).toBe(2)
  expect(view.getByText('codex')).toBeTruthy()
})
