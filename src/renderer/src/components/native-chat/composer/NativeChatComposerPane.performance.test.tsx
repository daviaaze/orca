// @vitest-environment happy-dom
import { memo, useRef, useState, type KeyboardEventHandler } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { NativeChatComposerFieldProps } from '../native-chat-composer-field-props'
import { composerTransport } from './submit/native-chat-composer-transport.test-fixture'
import { NativeChatComposerPane } from './NativeChatComposerPane'
import { updateNativeChatComposerDraft } from '../drafts/native-chat-composer-draft-store'
import { structuredSessionNotices } from '../messages/notices/native-chat-structured-session-notices'
import { useNativeChatComposerKeyDown } from './editor/use-native-chat-composer-keydown'
import type { NativeChatComposerInput } from './editor/native-chat-composer-input'
import { useNativeChatComposerNotice } from './controls/use-native-chat-composer-notice'
import type { NativeChatComposerNotice } from './controls/native-chat-composer-notice'
import type { NativeChatStructuredComposerTransport } from './submit/native-chat-structured-composer-transport'
import {
  useNativeChatComposerSubmit,
  type NativeChatComposerGoalMode
} from './submit/use-native-chat-composer-submit'

const probe = vi.hoisted(() => ({
  renders: 0,
  previous: new Map<string, unknown>(),
  changed: new Set<string>()
}))
vi.mock('./editor/NativeChatComposerField', async () => {
  // Vitest hoists this factory before static React imports are initialized.
  const { memo } = await import('react')
  return {
    NativeChatComposerField: memo(function Field(props: NativeChatComposerFieldProps) {
      probe.renders += 1
      for (const [key, value] of Object.entries(props)) {
        if (probe.previous.size > 0 && probe.previous.get(key) !== value) {
          probe.changed.add(key)
        }
      }
      probe.previous = new Map(Object.entries(props))
      return (
        <>
          <output>{props.notices.map((notice) => notice.text).join('\n')}</output>
          <button onClick={() => props.onSend()}>Send</button>
        </>
      )
    })
  }
})
afterEach(() => {
  cleanup()
  updateNativeChatComposerDraft('composer-perf', { text: '' }, 'immediate')
  useAppStore.setState(useAppStore.getInitialState(), true)
})

// Perf contract: a worktree switch changes the controller presentation, not the composer field.
it('retains the field when only controller presentation changes and still displays send errors', async () => {
  const delivered: string[] = []
  function Composer({ current, error = false }: { current: boolean; error?: boolean }) {
    return (
      <NativeChatComposerPane
        agent="claude"
        paneKey="composer-perf"
        terminalTabId="composer-tab"
        targetPtyId={null}
        structuredTransport={{
          ...composerTransport,
          capturePresentation: () => () => current,
          send: (text) => {
            delivered.push(`${current}:${text}`)
            return false
          }
        }}
        notices={error ? [{ key: 'send', kind: 'error', text: 'Send refused' }] : []}
      />
    )
  }
  const view = render(<Composer current />)
  await act(async () => {})
  const mounted = probe.renders
  for (let index = 0; index < 12; index += 1) {
    view.rerender(<Composer current={index % 2 === 0} />)
  }
  expect(probe.renders - mounted, [...probe.changed].join(', ')).toBe(0)
  act(() => updateNativeChatComposerDraft('composer-perf', { text: 'hello' }, 'immediate'))
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  })
  expect(delivered).toEqual(['false:hello'])
  view.rerender(<Composer current error />)
  expect(screen.getByRole('status').textContent).toBe('Send refused')
})

// Perf contract: native composer worktree switches must not redraw the editor for controller closures.
it('keeps the editor mounted without rendering again and dispatches the latest controller', () => {
  let renders = 0
  const Editor = memo(function Editor({
    onKeyDown
  }: {
    onKeyDown: KeyboardEventHandler<HTMLElement>
  }) {
    renders += 1
    return <textarea aria-label="Message" onKeyDown={onKeyDown} />
  })
  function Composer({ draft }: { draft: string }) {
    const [sent, setSent] = useState('')
    const onKeyDown = useNativeChatComposerKeyDown({
      autocomplete: { mode: 'none' },
      mentionFiles: { files: [], loading: false, failed: false },
      completeMention: () => {},
      activeSuggestion: 0,
      draft,
      isComposing: () => false,
      completePickerItem: () => {},
      dispatchPickerCommand: () => {},
      dismissPicker: () => {},
      interrupt: undefined,
      send: () => setSent(draft),
      setActiveSuggestion: () => {},
      setDraft: () => {},
      setCaret: () => {}
    })
    return (
      <>
        <Editor onKeyDown={onKeyDown} />
        <output>{sent}</output>
      </>
    )
  }
  const view = render(<Composer draft="first" />)
  for (let index = 0; index < 12; index += 1) {
    view.rerender(<Composer draft="latest" />)
  }
  expect(renders).toBe(1)
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
  expect(screen.getByRole('status').textContent).toBe('latest')
  expect(renders).toBe(1)
})

// Perf contract: worktree switches rebuild the pane notices without changing the composer's rows.
it('does not redraw unchanged pane notices and still displays new errors', () => {
  let renders = 0
  const Notices = memo(function Notices({
    notices
  }: {
    notices: readonly NativeChatComposerNotice[]
  }) {
    renders += 1
    return <output>{notices.map((notice) => notice.text).join('\n')}</output>
  })
  const retry = () => {}
  function Composer({ error }: { error: string | null }) {
    const chatNotices = structuredSessionNotices({
      launch: { lifecycle: null, failure: null, retry },
      agentLabel: 'Claude',
      sessionError: error,
      composerError: null
    })
    const { notices } = useNativeChatComposerNotice(chatNotices)
    return <Notices notices={notices} />
  }
  const view = render(<Composer error={null} />)
  for (let index = 0; index < 12; index += 1) {
    view.rerender(<Composer error={null} />)
  }
  expect(renders).toBe(1)
  view.rerender(<Composer error="Disconnected" />)
  expect(screen.getByRole('status').textContent).toBe('Disconnected')
  expect(renders).toBe(2)
})

// Perf contract: a native composer worktree switch changes transport presentation, not goal controls.
it('keeps goal controls unchanged when only the transport presentation changes', () => {
  let renders = 0
  const Goal = memo(function Goal({ mode }: { mode: NativeChatComposerGoalMode }) {
    renders += 1
    return (
      <button
        onClick={() =>
          mode.interceptPick(() => {})({
            kind: 'command',
            id: 'goal',
            name: 'goal',
            token: '/goal',
            builtin: true,
            skillCollision: false
          })
        }
      >
        {mode.active ? 'Objective' : 'Message'}
      </button>
    )
  })
  const images: NativeChatComposerFieldProps['imageAttachments'] = []
  function Composer({
    structuredTransport
  }: {
    structuredTransport: NativeChatStructuredComposerTransport
  }) {
    const [draft, setDraft] = useState('/goal')
    const [caret, setCaret] = useState(5)
    const textareaRef = useRef<NativeChatComposerInput>(null)
    const { goalMode } = useNativeChatComposerSubmit({
      agent: 'claude',
      draftScopeKey: 'composer-goal-perf',
      draft,
      caret,
      textareaRef,
      imageAttachments: images,
      disabled: false,
      sendPty: () => {},
      sendStructured: async () => true,
      setDraft,
      setCaret,
      structuredTransport
    })
    return <Goal mode={goalMode} />
  }
  const view = render(<Composer structuredTransport={composerTransport} />)
  for (let index = 0; index < 12; index += 1) {
    view.rerender(
      <Composer
        structuredTransport={{ ...composerTransport, capturePresentation: () => () => false }}
      />
    )
  }
  expect(renders).toBe(1)
  fireEvent.click(screen.getByRole('button', { name: 'Message' }))
  expect(screen.getByRole('button', { name: 'Objective' }).textContent).toBe('Objective')
  expect(renders).toBe(2)
})
