// @vitest-environment happy-dom
// Guards the ThinkBook worktree-switch incident: selecting a card must not rebuild its project peek.
import React, { type ComponentProps } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeRepo, makeWorktree } from '../../../worktree-jump/worktree-jump-palette-test-fixtures'
import WorktreeCard from '../surface/WorktreeCard'
import type * as PeekModule from '@/components/repo/project-peek/ProjectPeekPopover'

const counts = vi.hoisted(() => ({ peeks: 0 }))
vi.mock('@/components/repo/project-peek/ProjectPeekPopover', async (importOriginal) => {
  const actual = await importOriginal<typeof PeekModule>()
  return {
    ...actual,
    ProjectPeekPopover: React.memo(function CountedPeek(
      props: ComponentProps<typeof actual.ProjectPeekPopover>
    ) {
      counts.peeks++
      return <actual.ProjectPeekPopover {...props} />
    })
  }
})
afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})
it('does not render an unchanged project peek when its card becomes active', () => {
  const repo = makeRepo()
  const worktree = makeWorktree('repo-1::/root', 'root')
  const view = render(
    <TooltipProvider>
      <WorktreeCard worktree={worktree} repo={repo} isActive={false} showProjectName />
    </TooltipProvider>
  )
  counts.peeks = 0
  view.rerender(
    <TooltipProvider>
      <WorktreeCard worktree={worktree} repo={repo} isActive showProjectName />
    </TooltipProvider>
  )
  expect(counts.peeks).toBe(0)
})
