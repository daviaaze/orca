import { afterEach, expect, it } from 'vitest'
import { runProfileOperation } from './profile-operation-admission'
import * as browser from '../../browser/sessions/browser-profile-admission'

let fence: browser.BrowserProfileOperationBarrier | undefined
afterEach(() => fence?.resume())

it('rejects browser consumers without disabling unrelated profile writes after a browser-only fence', () => {
  fence = browser.pauseBrowserProfileOperations()
  const writes: string[] = []
  runProfileOperation(() => writes.push('settings saved'))
  expect(() => runProfileOperation(() => writes.push('browser secret read'), 'browser')).toThrow(
    'orca_browser_profile_switch_pending'
  )
  expect(writes).toEqual(['settings saved'])
})

it('aborts an admitted browser stream before late work can publish into the next owner', async () => {
  const release = Promise.withResolvers<void>()
  const writes: string[] = []
  let signal: AbortSignal | undefined
  const stream = browser.runBrowserProfileStream(async (admissionSignal) => {
    signal = admissionSignal
    await release.promise
    admissionSignal.throwIfAborted()
    writes.push('late A event')
  })
  const rejected = expect(stream).rejects.toThrow('orca_browser_profile_switch_pending')
  fence = browser.pauseBrowserProfileOperations()
  expect(signal?.aborted).toBe(true)
  release.resolve()
  await rejected
  await fence.drain()
  fence.resume()
  runProfileOperation(() => writes.push('B event'), 'browser')
  expect(writes).toEqual(['B event'])
})
