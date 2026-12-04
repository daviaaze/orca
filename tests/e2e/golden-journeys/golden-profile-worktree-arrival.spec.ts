import { expect } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { getActiveWorktreeId, waitForSessionReady } from '../desktop/renderer-probes/store'
import { activeProfile, switchTo } from './browser-profile-cutover.test-fixture'

test('restores the open editor and both real worktrees on A → B → A without a manual refresh @golden', async ({
  orcaPage
}, testInfo) => {
  // Cold Git worktree discovery and two Electron document reloads share this journey.
  test.setTimeout(180_000)
  await waitForSessionReady(orcaPage)
  const a = await activeProfile(orcaPage)
  const activeWorktree = await getActiveWorktreeId(orcaPage)
  if (!activeWorktree) {
    throw new Error('The seeded worktree did not become active')
  }
  const repoId = await orcaPage.evaluate((id) => {
    const state = window.__store?.getState()
    return state?.repos.find((repo) =>
      state.worktreesByRepo[repo.id]?.some((worktree) => worktree.id === id)
    )?.id
  }, activeWorktree)
  if (!repoId) {
    throw new Error('The seeded worktree lost its project')
  }
  const beforeWorktrees = await orcaPage.evaluate(
    (id) =>
      window.__store
        ?.getState()
        .worktreesByRepo[id]?.map((worktree) => worktree.id)
        .sort() ?? [],
    repoId
  )
  expect(beforeWorktrees.length).toBeGreaterThanOrEqual(2)

  await orcaPage.getByRole('button', { name: 'Explorer' }).click()
  const readme = orcaPage
    .locator('[data-orca-explorer-shell] [data-file-explorer-row]')
    .filter({ has: orcaPage.getByText('README.md', { exact: true }) })
  await expect(readme).toBeVisible()
  await readme.click()
  await expect(orcaPage.locator('.editor-header-path').first()).toContainText('README.md')
  await expect(orcaPage.locator('.rich-markdown-editor')).toContainText('Orca E2E Test Repo')
  await orcaPage.screenshot({ path: testInfo.outputPath('before-worktree-editor-A.png') })

  const created = await orcaPage.evaluate(() =>
    window.api.orcaProfiles.createLocal({ name: 'Workspace B' })
  )
  if ('status' in created) {
    throw new Error(`Could not create Workspace B: ${created.code}`)
  }
  const b = created.profile.id
  await switchTo(orcaPage, b)
  await waitForSessionReady(orcaPage)
  expect(await activeProfile(orcaPage)).toBe(b)
  await orcaPage.screenshot({ path: testInfo.outputPath('middle-profile-B.png') })
  await switchTo(orcaPage, a)
  await waitForSessionReady(orcaPage)
  expect(await activeProfile(orcaPage)).toBe(a)
  expect(
    await orcaPage.evaluate(
      (id) =>
        window.__store
          ?.getState()
          .worktreesByRepo[id]?.map((worktree) => worktree.id)
          .sort() ?? [],
      repoId
    )
  ).toEqual(beforeWorktrees)
  expect(await getActiveWorktreeId(orcaPage)).toBe(activeWorktree)
  await expect(
    orcaPage.locator(`[role="option"][data-worktree-id="${activeWorktree}"]`)
  ).toHaveAttribute('aria-current', 'page')
  await expect(orcaPage.locator('.editor-header-path').first()).toContainText('README.md')
  await expect(orcaPage.locator('.rich-markdown-editor')).toContainText('Orca E2E Test Repo')
  await orcaPage.screenshot({ path: testInfo.outputPath('after-worktree-editor-A.png') })
})
