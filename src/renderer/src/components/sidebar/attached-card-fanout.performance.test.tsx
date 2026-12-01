// @vitest-environment happy-dom
// Guards the ThinkBook worktree-switch incident: bot-line child ids must not invalidate unchanged cards.
import React, { type ComponentProps } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeRepo, makeWorktree } from '../worktree-jump/worktree-jump-palette-test-fixtures'
import { AttachedWorktreeCards } from './AttachedWorktreeCards'
import type * as CardModule from './workspace-card/surface/WorktreeCard'

const counts = vi.hoisted(() => ({ cards: 0 }))
vi.mock('./workspace-card/surface/WorktreeCard', async (importOriginal) => {
  const actual = await importOriginal<typeof CardModule>()
  return {
    ...actual,
    default: React.memo(function CountedCard(props: ComponentProps<typeof actual.default>) {
      counts.cards++
      return <actual.default {...props} />
    })
  }
})
afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})
it('does not render inactive bot-line cards when another worktree becomes active', () => {
  const roots = [makeWorktree('repo-1::/root', 'root'), makeWorktree('repo-1::/other', 'other')]
  useAppStore.setState({ repos: [makeRepo()] })
  render(
    <TooltipProvider>
      <AttachedWorktreeCards
        roots={roots}
        lineageChildrenByParentIdentity={new Map()}
        compactLine
      />
    </TooltipProvider>
  )
  counts.cards = 0
  act(() => useAppStore.setState({ activeWorktreeId: 'repo-1::/elsewhere' }))
  expect(counts.cards).toBe(0)
})
