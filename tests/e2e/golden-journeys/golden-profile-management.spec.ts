import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { expect, type Locator, type Page } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForSessionReady } from '../desktop/renderer-probes/store'

test.use({ seedTestRepo: false })

type ProfileIndexFile = {
  activeProfileId: string
  profiles: { id: string; name: string }[]
}

const PERSONAL_ID = 'local-default'

function readIndex(userDataDir: string): ProfileIndexFile {
  return JSON.parse(readFileSync(path.join(userDataDir, 'orca-profile-index.json'), 'utf-8'))
}

function idOf(userDataDir: string, name: string): string {
  const profile = readIndex(userDataDir).profiles.find((candidate) => candidate.name === name)
  if (!profile) {
    throw new Error(`no profile named ${name} in the on-disk index`)
  }
  return profile.id
}

function snapshotProfileDir(dir: string): Record<string, string> {
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((entry) =>
    statSync(path.join(dir, entry)).isFile()
  )
  return Object.fromEntries(
    files.map((entry): [string, string] => [
      entry,
      createHash('sha256')
        .update(readFileSync(path.join(dir, entry)))
        .digest('hex')
    ])
  )
}

function profileRow(page: Page, name: string): Locator {
  return page
    .locator('#profiles [class~="@container/server-row"]')
    .filter({ has: page.getByRole('button', { name: `More actions for ${name}`, exact: true }) })
}

async function openProfilesSettings(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window.__store!.getState()
    state.openSettingsTarget({ pane: 'profiles', repoId: null })
    state.openSettingsPage()
  })
  await expect(page.locator('#profiles')).toBeVisible()
}

async function createProfile(page: Page, name: string): Promise<void> {
  await page.locator('#profiles').getByRole('button', { name: 'New profile', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Name', { exact: true }).fill(name)
  await dialog.getByRole('button', { name: 'Create profile', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(profileRow(page, name)).toBeVisible()
}

// A switch reloads the same window (no restart); wait for the reloaded session before continuing.
async function switchProfile(page: Page, name: string): Promise<void> {
  await Promise.all([
    page.waitForEvent('load'),
    profileRow(page, name).getByRole('button', { name: 'Switch', exact: true }).click()
  ])
  await waitForSessionReady(page)
}

async function openRowMenu(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: `More actions for ${name}`, exact: true }).click()
}

async function expectDeleteBlocked(page: Page, name: string, reason: string): Promise<void> {
  await openRowMenu(page, name)
  await expect(page.getByRole('menuitem', { name: 'Delete…' })).toBeDisabled()
  await expect(page.getByText(reason, { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toBeHidden()
}

function deleteThroughIpc(page: Page, profileId: string): Promise<unknown> {
  return page.evaluate((id) => window.api.orcaProfiles.deleteProfile({ profileId: id }), profileId)
}

test('manages profiles in Settings and deletes only idle ones @profile-management-golden', async ({
  electronApp,
  orcaPage: page
}) => {
  const userDataDir = await electronApp.evaluate(({ app }) => app.getPath('userData'))

  await waitForSessionReady(page)
  await openProfilesSettings(page)
  await expect(profileRow(page, 'Personal').getByText('Active', { exact: true })).toBeVisible()

  // Create "Work" and refuse a case-insensitive duplicate of "Personal".
  await createProfile(page, 'Work')
  const workId = idOf(userDataDir, 'Work')

  await page.locator('#profiles').getByRole('button', { name: 'New profile', exact: true }).click()
  const createDialog = page.getByRole('dialog')
  await createDialog.getByLabel('Name', { exact: true }).fill('personal')
  await expect(createDialog.getByText('Another profile already has this name.')).toBeVisible()
  await expect(
    createDialog.getByRole('button', { name: 'Create profile', exact: true })
  ).toBeDisabled()
  await createDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(createDialog).toBeHidden()
  expect(
    readIndex(userDataDir)
      .profiles.map((profile) => profile.name)
      .sort()
  ).toEqual(['Personal', 'Work'])

  // Rename "Work" to "Client"; the id must survive the rename.
  await openRowMenu(page, 'Work')
  await page.getByRole('menuitem', { name: 'Rename…' }).click()
  const renameDialog = page.getByRole('dialog')
  await renameDialog.getByLabel('Name', { exact: true }).fill('Personal')
  await expect(renameDialog.getByText('Another profile already has this name.')).toBeVisible()
  await renameDialog.getByLabel('Name', { exact: true }).fill('Client')
  await renameDialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(renameDialog).toBeHidden()
  await expect(profileRow(page, 'Client')).toBeVisible()
  await expect(profileRow(page, 'Work')).toHaveCount(0)
  expect(idOf(userDataDir, 'Client')).toBe(workId)

  // Switch to Client: it is a fresh profile, so onboarding shows once before Settings is reachable.
  await switchProfile(page, 'Client')
  await page.getByRole('button', { name: 'Set up later', exact: true }).click()
  await openProfilesSettings(page)
  await expect(profileRow(page, 'Client').getByText('Active', { exact: true })).toBeVisible()
  expect(readIndex(userDataDir).activeProfileId).toBe(workId)
  await expectDeleteBlocked(page, 'Client', 'Switch to another profile to delete this one.')
  await expect(deleteThroughIpc(page, workId)).rejects.toThrow('orca_profile_delete_blocked_active')
  await expectDeleteBlocked(page, 'Personal', 'The default profile can’t be deleted.')
  await expect(deleteThroughIpc(page, PERSONAL_ID)).rejects.toThrow(
    'orca_profile_delete_blocked_default'
  )

  // Switch back to Personal: Client was opened this run, so deletion needs a restart.
  await switchProfile(page, 'Personal')
  await openProfilesSettings(page)
  await expect(profileRow(page, 'Personal').getByText('Active', { exact: true })).toBeVisible()
  await expectDeleteBlocked(
    page,
    'Client',
    'Restart Orca to delete this profile. It has been open since Orca started.'
  )
  await expect(deleteThroughIpc(page, workId)).rejects.toThrow(
    'orca_profile_delete_blocked_restart-required'
  )
  const clientDir = path.join(userDataDir, 'profiles', workId)
  const clientBefore = snapshotProfileDir(clientDir)
  expect(Object.keys(clientBefore).length).toBeGreaterThan(0)

  // Create and delete an idle profile; Client's files must not change.
  await createProfile(page, 'Scratch')
  const scratchId = idOf(userDataDir, 'Scratch')
  await openRowMenu(page, 'Scratch')
  await expect(page.getByRole('menuitem', { name: 'Delete…' })).toBeEnabled()
  await page.getByRole('menuitem', { name: 'Delete…' }).click()
  const deleteDialog = page.getByRole('dialog')
  await expect(deleteDialog.getByText('Delete profile “Scratch”?', { exact: true })).toBeVisible()
  await deleteDialog.getByRole('button', { name: 'Delete profile', exact: true }).click()
  await expect(deleteDialog).toBeHidden()
  await expect(profileRow(page, 'Scratch')).toHaveCount(0)

  expect(readIndex(userDataDir).profiles.map((profile) => profile.id)).not.toContain(scratchId)
  expect(
    readIndex(userDataDir)
      .profiles.map((profile) => profile.name)
      .sort()
  ).toEqual(['Client', 'Personal'])
  await expect
    .poll(() =>
      readdirSync(path.join(userDataDir, 'profiles')).filter((entry) => entry.startsWith(scratchId))
    )
    .toEqual([])
  expect(snapshotProfileDir(clientDir)).toEqual(clientBefore)
})
