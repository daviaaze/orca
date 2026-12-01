// @vitest-environment happy-dom
// Perf contract: native-chat switch fanout (qw); an unchanged hidden pane must not render its session.
import { act, cleanup, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatStructuredViewProps } from './native-chat-view-types'

const session = vi.hoisted(() => ({ renders: 0 }))

vi.mock('./NativeChatStructuredSession', () => ({
  NativeChatStructuredSession: ({ isVisible }: NativeChatStructuredViewProps) => {
    session.renders++
    return <output>{isVisible ? 'visible' : 'hidden'}</output>
  }
}))
vi.mock('../bots/use-bot-chat-composer-room', () => ({
  BotChatRoom: ({ children }: { children: ReactNode }) => children
}))
vi.mock('./native-chat-transcript-scope', () => ({
  NativeChatTabTranscriptScope: ({ children }: { children: ReactNode }) => children
}))
vi.mock('./native-chat-workers-context', () => ({
  NativeChatWorkersProvider: ({ children }: { children: ReactNode }) => children
}))
vi.mock('./attachments/intake/NativeChatPaneFileDropSurface', () => ({
  NativeChatPaneFileDropSurface: ({ children }: { children: ReactNode }) => children
}))
vi.mock('./NativeChatResolvedView', () => ({ NativeChatResolvedView: () => null }))
vi.mock('./host-access/NativeChatSessionGate', () => ({ NativeChatSessionGate: () => null }))
vi.mock('./session/status/use-native-chat-status-entry', () => ({
  useNativeChatStatusEntry: () => null
}))

import { useAppStore } from '@/store'
import NativeChatView from './NativeChatView'

const initialState = useAppStore.getState()
const target: NativeChatStructuredViewProps['target'] = { kind: 'local' }

function Pane() {
  const activeWorktreeId = useAppStore((state) => state.activeWorktreeId)
  const isVisible = activeWorktreeId === 'chat-owner'
  return (
    <NativeChatView
      mode="structured"
      tabId="chat-tab"
      groupId="chat-group"
      sessionId="session-1"
      agent="claude"
      target={target}
      isVisible={isVisible}
      isFocusedGroup={isVisible}
    />
  )
}

afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
})

it('keeps a hidden session still across unrelated worktree switches and updates when revealed', () => {
  useAppStore.setState({ activeWorktreeId: 'other-a' })
  session.renders = 0
  const view = render(<Pane />)
  expect(view.container.textContent).toBe('hidden')
  expect(session.renders).toBe(1)
  for (const activeWorktreeId of ['other-b', 'other-c', 'other-a']) {
    act(() => useAppStore.setState({ activeWorktreeId }))
  }
  expect(session.renders).toBe(1)
  act(() => useAppStore.setState({ activeWorktreeId: 'chat-owner' }))
  expect(view.container.textContent).toBe('visible')
  expect(session.renders).toBe(2)
})
