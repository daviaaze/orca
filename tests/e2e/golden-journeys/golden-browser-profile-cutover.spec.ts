import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import {
  activeProfile,
  appPage,
  closeProbe,
  createCookieOrigin,
  defaultPartition,
  installSyntheticSealing,
  loginNames,
  probe,
  saveLogin,
  switchTo,
  waitForProfileDocument
} from './browser-profile-cutover.test-fixture'

test.use({ seedTestRepo: false })

test('isolates same-origin cookies and vaults through A → B → A, including failed B preparation and late A writes @browser-profile-cutover', async ({
  electronApp
}, testInfo) => {
  const orcaPage = await appPage(electronApp)
  const cookieOrigin = await createCookieOrigin()
  const { origin } = cookieOrigin
  const observations: unknown[] = []
  const mainWindow = await electronApp.browserWindow(orcaPage)
  const identity = await mainWindow.evaluate((window) => ({
    pid: process.pid,
    windowId: window.id
  }))
  let releaseLate: (() => Promise<void>) | undefined
  let keptGuestId: number | undefined
  try {
    await installSyntheticSealing(electronApp)
    const a = await activeProfile(orcaPage)
    const created = await orcaPage.evaluate(() =>
      window.api.orcaProfiles.createLocal({ name: 'Synthetic B' })
    )
    if ('status' in created) {
      throw new Error(`Creating Synthetic B was refused: ${created.code}`)
    }
    const b = created.profile.id
    const partitionA = await defaultPartition(orcaPage)
    await probe(electronApp, partitionA, `${origin}/?seed=A`)
    const guestA = await probe(electronApp, partitionA, origin, true)
    keptGuestId = guestA.guestId
    expect(guestA.page).toEqual({ cookies: { sid: 'A', persistent: 'A' }, storage: 'A' })
    await saveLogin(orcaPage, origin, 'A')
    // An unobserved live form cannot be certified restorable: refuse without destroying or reloading it.
    await electronApp.evaluate(
      ({ webContents }, id) =>
        webContents
          .fromId(id)!
          .executeJavaScript(
            "document.body.innerHTML = '<input aria-label=\"Draft\">'; document.querySelector('input').value = 'draft-A'"
          ),
      guestA.guestId
    )
    await expect(
      orcaPage.evaluate((profileId) => window.api.orcaProfiles.switchProfile({ profileId }), b)
    ).resolves.toMatchObject({
      status: 'refused',
      code: 'orca_browser_profile_switch_protected_state'
    })
    expect(await activeProfile(orcaPage)).toBe(a)
    expect(await defaultPartition(orcaPage)).toBe(partitionA)
    expect(await loginNames(orcaPage)).toEqual(['A'])
    expect(
      await electronApp.evaluate(
        ({ webContents }, id) =>
          webContents.fromId(id)!.executeJavaScript("document.querySelector('input').value"),
        guestA.guestId
      )
    ).toBe('draft-A')
    await closeProbe(electronApp, guestA.guestId)
    keptGuestId = undefined
    const late = await electronApp.evaluateHandle(
      ({ session }, { partitionA, origin }) => {
        const target = session.fromPartition(partitionA)
        const gate = Promise.withResolvers<void>()
        const done = gate.promise.then(() =>
          target.cookies.set({ url: origin, name: 'late', value: 'A-late' })
        )
        return { release: gate.resolve, done }
      },
      { partitionA, origin }
    )
    releaseLate = () =>
      late.evaluate(async (held) => {
        held.release()
        await held.done
      })

    await switchTo(orcaPage, b)
    const partitionB = await defaultPartition(orcaPage)
    expect(partitionB).not.toBe(partitionA)
    expect((await probe(electronApp, partitionB, origin)).page).toEqual({
      cookies: {},
      storage: null
    })
    expect(await loginNames(orcaPage)).toEqual([])
    await probe(electronApp, partitionB, `${origin}/?seed=B`)
    await saveLogin(orcaPage, origin, 'B')
    await releaseLate()
    await late.dispose()
    releaseLate = undefined
    const guestB = await probe(electronApp, partitionB, origin)
    expect(guestB.page).toEqual({ cookies: { sid: 'B', persistent: 'B' }, storage: 'B' })
    expect(await loginNames(orcaPage)).toEqual(['B'])
    observations.push({ profile: 'B', partition: partitionB, ...guestB.page })

    await switchTo(orcaPage, a)
    expect(await defaultPartition(orcaPage)).toBe(partitionA)
    expect((await probe(electronApp, partitionA, origin)).page).toEqual({
      cookies: { sid: 'A', persistent: 'A', late: 'A-late' },
      storage: 'A'
    })
    expect(await loginNames(orcaPage)).toEqual(['A'])

    const root = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    const metadata = join(root, 'profiles', b, 'browser-session-meta.json')
    const previous = existsSync(metadata) ? readFileSync(metadata) : null
    writeFileSync(metadata, '{incomplete')
    try {
      await Promise.all([
        orcaPage.waitForEvent('domcontentloaded'),
        orcaPage
          .evaluate(async (profileId) => {
            try {
              await window.api.orcaProfiles.switchProfile({ profileId })
              return 'unexpectedly-switched'
            } catch (error) {
              return String(error)
            }
          }, b)
          .catch((error: Error) => {
            if (!error.message.includes('Execution context was destroyed')) {
              throw error
            }
          })
      ])
      await waitForProfileDocument(orcaPage, a)
      expect(
        JSON.parse(readFileSync(join(root, 'orca-profile-index.json'), 'utf8')).activeProfileId
      ).toBe(a)
      const restored = await probe(electronApp, await defaultPartition(orcaPage), origin)
      expect(restored.page).toEqual({
        cookies: { sid: 'A', persistent: 'A', late: 'A-late' },
        storage: 'A'
      })
      await saveLogin(orcaPage, origin, 'A-after-rollback')
      expect(await loginNames(orcaPage)).toEqual(['A', 'A-after-rollback'])
      observations.push({
        profile: 'A-after-rollback',
        ...restored.page,
        vault: ['A', 'A-after-rollback']
      })
    } finally {
      if (previous) {
        writeFileSync(metadata, previous)
      } else {
        rmSync(metadata, { force: true })
      }
    }
    // Reusing both profiles again catches terminal-close latches and stale default-profile caches.
    await switchTo(orcaPage, b)
    expect((await probe(electronApp, await defaultPartition(orcaPage), origin)).page).toEqual({
      cookies: { sid: 'B', persistent: 'B' },
      storage: 'B'
    })
    expect(await loginNames(orcaPage)).toEqual(['B'])
    await switchTo(orcaPage, a)
    const main = await electronApp.browserWindow(orcaPage)
    expect(await main.evaluate((window) => ({ pid: process.pid, windowId: window.id }))).toEqual(
      identity
    )
    expect(await activeProfile(orcaPage)).toBe(a)
    await orcaPage.getByRole('button', { name: 'Settings', exact: true }).click()
    await expect(orcaPage.getByPlaceholder('Search settings')).toBeVisible()
    await orcaPage.screenshot({
      path: testInfo.outputPath('profile-A-restored.png'),
      animations: 'disabled'
    })
    await testInfo.attach('browser-profile-ownership', {
      body: Buffer.from(JSON.stringify({ identity, observations })),
      contentType: 'application/json'
    })
  } finally {
    await releaseLate?.()
    if (keptGuestId !== undefined) {
      await closeProbe(electronApp, keptGuestId)
    }
    await cookieOrigin.close()
  }
})

test('fences only browser admission when outgoing native teardown cannot be confirmed @browser-profile-cutover', async ({
  electronApp
}, testInfo) => {
  const orcaPage = await appPage(electronApp)
  const a = await activeProfile(orcaPage)
  const created = await orcaPage.evaluate(() =>
    window.api.orcaProfiles.createLocal({ name: 'Uncommittable B' })
  )
  if ('status' in created) {
    throw new Error(`Creating Uncommittable B was refused: ${created.code}`)
  }
  const b = created.profile.id
  const partition = await defaultPartition(orcaPage)
  const cookieOrigin = await createCookieOrigin()
  const fault = await electronApp.evaluateHandle(({ session }, partition) => {
    const target = session.fromPartition(partition)
    const close = target.closeAllConnections.bind(target)
    target.closeAllConnections = async () => {
      throw new Error('Synthetic native connection teardown failure')
    }
    return { target, close }
  }, partition)
  try {
    await expect(
      orcaPage.evaluate((profileId) => window.api.orcaProfiles.switchProfile({ profileId }), b)
    ).resolves.toMatchObject({
      status: 'refused',
      code: 'orca_browser_profile_rollback_failed_restart_required'
    })
    expect(await activeProfile(orcaPage)).toBe(a)
    await expect(
      orcaPage.getByRole('alert').filter({ hasText: 'The in-app browser is paused' })
    ).toBeVisible()
    await orcaPage.screenshot({ path: testInfo.outputPath('after-A4-browser-paused.png') })
    await expect(defaultPartition(orcaPage)).rejects.toThrow('orca_browser_profile_switch_pending')
    await expect(
      orcaPage.evaluate((profileId) => window.api.orcaProfiles.switchProfile({ profileId }), b)
    ).resolves.toMatchObject({ status: 'refused', code: 'orca_browser_profile_switch_pending' })
    await expect(defaultPartition(orcaPage)).rejects.toThrow('orca_browser_profile_switch_pending')
    expect(
      await electronApp.evaluate(
        async ({ session }, { partition, origin }) => {
          try {
            await session.fromPartition(partition).fetch(origin)
            return 'unsafe'
          } catch (error) {
            return String(error)
          }
        },
        { partition, origin: cookieOrigin.origin }
      )
    ).toContain('ERR_BLOCKED_BY_CLIENT')
    // Non-browser IPC and window input remain usable on the proven-consistent outgoing store.
    await orcaPage.getByRole('button', { name: 'Settings', exact: true }).click()
    await expect(orcaPage.getByPlaceholder('Search settings')).toBeVisible()
  } finally {
    await fault.evaluate(({ target, close }) => {
      target.closeAllConnections = close
    })
    await fault.dispose()
    await cookieOrigin.close()
  }
})
