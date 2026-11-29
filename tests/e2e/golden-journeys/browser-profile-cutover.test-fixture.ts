import { createServer } from 'node:http'
import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'

export async function appPage(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow()
  await page.waitForURL(/index\.html(?:[?#]|$)/)
  await page.waitForFunction(() => Boolean(window.api) && document.readyState === 'complete')
  return page
}

export async function defaultPartition(page: Page): Promise<string> {
  const partition = await page.evaluate(() =>
    window.api.browser.sessionResolvePartition({ profileId: null })
  )
  expect(partition).toBeTruthy()
  return partition!
}

export async function activeProfile(page: Page): Promise<string> {
  return page.evaluate(async () => (await window.api.orcaProfiles.list()).activeProfileId)
}

export async function waitForProfileDocument(page: Page, profileId: string): Promise<void> {
  await page.waitForFunction(async (expected) => {
    if (!window.api || document.readyState !== 'complete') {
      return false
    }
    return (await window.api.orcaProfiles.list()).activeProfileId === expected
  }, profileId)
}

export async function switchTo(page: Page, profileId: string): Promise<void> {
  await Promise.all([
    page.waitForEvent('domcontentloaded'),
    page
      .evaluate((profileId) => window.api.orcaProfiles.switchProfile({ profileId }), profileId)
      .catch((error: Error) => {
        if (!error.message.includes('Execution context was destroyed')) {
          throw error
        }
      })
  ])
  await waitForProfileDocument(page, profileId)
}

export async function probe(
  app: ElectronApplication,
  partition: string,
  url: string,
  keep = false
) {
  const result = await app.evaluate(
    async ({ BrowserWindow }, { partition, url, keep }) => {
      const window = new BrowserWindow({
        show: false,
        width: 640,
        height: 480,
        webPreferences: { partition, sandbox: true }
      })
      try {
        await window.loadURL(url)
        const body: string = await window.webContents.executeJavaScript('document.body.textContent')
        return { guestId: window.webContents.id, body }
      } finally {
        if (!keep) {
          window.destroy()
        }
      }
    },
    { partition, url, keep }
  )
  return { guestId: result.guestId, page: JSON.parse(result.body) }
}

export async function closeProbe(app: ElectronApplication, guestId: number): Promise<void> {
  await app.evaluate(({ BrowserWindow, webContents }, id) => {
    const contents = webContents.fromId(id)
    if (contents) {
      BrowserWindow.fromWebContents(contents)?.destroy()
    }
  }, guestId)
}

// Only synthetic logins in fixture-owned HOME; never contact a desktop keyring or real credentials.
export async function installSyntheticSealing(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app, safeStorage }) => {
    if (!app.getPath('userData').includes('orca-e2e-userdata-')) {
      throw new Error('Not a disposable fixture')
    }
    const { randomBytes, createCipheriv, createDecipheriv } =
      process.getBuiltinModule('node:crypto')
    const key = randomBytes(32)
    safeStorage.isEncryptionAvailable = () => true
    safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret'
    safeStorage.encryptString = (plain) => {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
      return Buffer.concat([nonce, cipher.getAuthTag(), encrypted])
    }
    safeStorage.decryptString = (sealed) => {
      const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12))
      decipher.setAuthTag(sealed.subarray(12, 28))
      return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString(
        'utf8'
      )
    }
  })
}

export async function saveLogin(page: Page, site: string, username: string): Promise<void> {
  expect(
    await page.evaluate(
      ({ site, username }) =>
        window.api.browserPasswords.addEntry({
          browserProfileId: 'default',
          site,
          username,
          password: `synthetic-${username}`,
          note: ''
        }),
      { site, username }
    )
  ).toEqual({ ok: true })
}

export async function loginNames(page: Page): Promise<string[] | undefined> {
  return page.evaluate(async () =>
    (await window.api.browserPasswords.list({ browserProfileId: 'default' }))?.map(
      (entry) => entry.username
    )
  )
}

export async function createCookieOrigin(): Promise<{
  origin: string
  close: () => Promise<void>
}> {
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://127.0.0.1')
    const seed = url.searchParams.get('seed')
    if (seed) {
      response.setHeader('set-cookie', [
        `sid=${seed}; Path=/; HttpOnly; SameSite=Lax`,
        `persistent=${seed}; Path=/; Max-Age=3600; SameSite=Lax`
      ])
    }
    const cookies = Object.fromEntries(
      (request.headers.cookie ?? '')
        .split('; ')
        .filter(Boolean)
        .map((pair) => pair.split('='))
    )
    response.setHeader('content-type', 'text/html')
    response.end(
      `<!doctype html><title>Profile isolation fixture</title><body><script>${seed ? `localStorage.setItem('owner', ${JSON.stringify(seed)});` : ''}document.body.textContent = JSON.stringify({ cookies: ${JSON.stringify(cookies)}, storage: localStorage.getItem('owner') });</script>`
    )
  })
  const listening = Promise.withResolvers<void>()
  server.once('error', listening.reject)
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Missing fixture listener')
  }
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections()
      const closed = Promise.withResolvers<void>()
      server.close((error) => (error ? closed.reject(error) : closed.resolve()))
      await closed.promise
    }
  }
}
