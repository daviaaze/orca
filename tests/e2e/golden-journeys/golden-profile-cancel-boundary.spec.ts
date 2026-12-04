import { expect } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import {
  activeProfile,
  defaultPartition,
  waitForProfileDocument
} from './browser-profile-cutover.test-fixture'

test.use({ seedTestRepo: false })

test('keeps an unrelated typed dialog on keyboard Cancel before teardown and refuses Cancel once teardown starts @golden', async ({
  electronApp,
  orcaPage
}, testInfo) => {
  // Two real Electron cutovers exercise both sides of the teardown boundary in one app.
  test.setTimeout(180_000)
  const a = await activeProfile(orcaPage)
  const created = await orcaPage.evaluate(() =>
    window.api.orcaProfiles.createLocal({ name: 'Switch target' })
  )
  if ('status' in created) {
    throw new Error(`Could not create switch target: ${created.code}`)
  }
  const b = created.profile.id
  await orcaPage.getByRole('button', { name: 'Settings', exact: true }).click()
  await orcaPage.getByRole('button', { name: 'Profiles', exact: true }).click()
  await orcaPage.getByRole('button', { name: 'New profile' }).click()
  const draftDialog = orcaPage.getByRole('dialog', { name: 'New profile' })
  const draft = draftDialog.getByRole('textbox', { name: 'Name' })
  await draft.fill('An unsaved unrelated draft')
  await expect(draft).toBeFocused()
  const createBounds = await draftDialog
    .getByRole('button', { name: 'Create profile' })
    .boundingBox()
  if (!createBounds) {
    throw new Error('The unrelated dialog submit control is not laid out')
  }
  const blockedSubmitX = createBounds.x + createBounds.width / 2
  const blockedSubmitY = createBounds.y + createBounds.height / 2
  const heldDraftInput = orcaPage.locator('[role="dialog"] input').first()
  await orcaPage.screenshot({ path: testInfo.outputPath('before-focused-profile-draft.png') })
  let documentReloads = 0
  orcaPage.on('domcontentloaded', () => {
    documentReloads += 1
  })

  // Hold the real renderer's native-unload reply, not an artificial profile/store state.
  const checkpoint = await electronApp.evaluateHandle(({ ipcMain }) => {
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const emit = ipcMain.emit.bind(ipcMain)
    let intercepted = false
    ipcMain.emit = (channel, ...args) => {
      if (channel === 'app:native-unload-prepared' && !intercepted) {
        intercepted = true
        entered.resolve()
        void resume.promise.then(() => emit(channel, ...args))
        return true
      }
      return emit(channel, ...args)
    }
    return {
      entered: entered.promise,
      release: () => {
        ipcMain.emit = emit
        resume.resolve()
      }
    }
  })
  try {
    const pending = orcaPage.evaluate(
      (profileId) => window.api.orcaProfiles.switchProfile({ profileId }),
      b
    )
    await checkpoint.evaluate(async (held) => held.entered)
    const overlay = orcaPage.getByRole('dialog', { name: 'Switching to Switch target' })
    await expect(overlay).toBeVisible()
    await orcaPage.keyboard.type('x')
    await orcaPage.mouse.click(blockedSubmitX, blockedSubmitY)
    await expect(heldDraftInput).toHaveValue('An unsaved unrelated draft')
    await orcaPage.screenshot({ path: testInfo.outputPath('held-before-browser-teardown.png') })
    const cancel = overlay.getByRole('button', { name: 'Cancel' })
    await orcaPage.keyboard.press('Tab')
    await expect(cancel).toBeFocused()
    await orcaPage.keyboard.press('Enter')
    await checkpoint.evaluate((held) => held.release())
    await expect(pending).resolves.toMatchObject({
      status: 'refused',
      code: 'orca_profile_switch_canceled'
    })
    await expect(overlay).toBeHidden()
    await expect(draftDialog).toBeVisible()
    await expect(draft).toHaveValue('An unsaved unrelated draft')
    await expect(draft).toBeFocused()
    expect(documentReloads).toBe(0)
    expect(await activeProfile(orcaPage)).toBe(a)
    expect((await orcaPage.evaluate(() => window.api.orcaProfiles.list())).profiles).toHaveLength(2)
    await orcaPage.screenshot({ path: testInfo.outputPath('after-cancel-draft-preserved.png') })
  } finally {
    await checkpoint.evaluate((held) => held.release()).catch(() => undefined)
    await checkpoint.dispose()
  }

  const partition = await defaultPartition(orcaPage)
  const retirement = await electronApp.evaluateHandle(({ session }, partition) => {
    const target = session.fromPartition(partition)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const close = target.closeAllConnections.bind(target)
    target.closeAllConnections = async () => {
      entered.resolve()
      await release.promise
      await close()
    }
    return {
      entered: entered.promise,
      release: () => {
        target.closeAllConnections = close
        release.resolve()
      }
    }
  }, partition)
  try {
    const pending = orcaPage
      .evaluate((profileId) => window.api.orcaProfiles.switchProfile({ profileId }), b)
      .catch((error: Error) => {
        if (!error.message.includes('Execution context was destroyed')) {
          throw error
        }
      })
    await retirement.evaluate(async (held) => held.entered)
    await expect
      .poll(() => orcaPage.evaluate(() => window.__store?.getState().orcaProfileProgress))
      .toMatchObject({ phase: 'browser-retiring', canCancel: false })
    const progress = await orcaPage.evaluate(() => window.__store?.getState().orcaProfileProgress)
    expect(progress).toMatchObject({ phase: 'browser-retiring', canCancel: false })
    expect(
      await orcaPage.evaluate(
        (state) => window.api.orcaProfiles.cancelSwitch(state.profileId, state.requestId),
        { profileId: b, requestId: progress?.requestId ?? '' }
      )
    ).toBe(false)
    const overlay = orcaPage.getByRole('dialog', { name: 'Switching to Switch target' })
    await expect(
      overlay.getByText('Cancel is unavailable once browser pages are closing.')
    ).toBeVisible()
    await expect(overlay.getByRole('button', { name: 'Cancel' })).toHaveCount(0)
    await orcaPage.keyboard.type('x')
    await orcaPage.mouse.click(blockedSubmitX, blockedSubmitY)
    await expect(heldDraftInput).toHaveValue('An unsaved unrelated draft')
    await orcaPage.screenshot({ path: testInfo.outputPath('held-after-browser-teardown.png') })
    const loaded = orcaPage.waitForEvent('domcontentloaded')
    await retirement.evaluate((held) => held.release())
    await loaded
    await pending
    await waitForProfileDocument(orcaPage, b)
    expect((await orcaPage.evaluate(() => window.api.orcaProfiles.list())).profiles).toHaveLength(2)
  } finally {
    await retirement.evaluate((held) => held.release()).catch(() => undefined)
    await retirement.dispose()
  }
})
