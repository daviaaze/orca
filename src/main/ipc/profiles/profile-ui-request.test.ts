import { expect, it, vi } from 'vitest'
import { isRegisteredProfileUiMainFrame } from './profile-ui-request'

const frames = vi.hoisted(() => ({
  primary: { mainFrame: {} },
  auxiliary: { mainFrame: {} },
  guest: { mainFrame: {} },
  retired: { mainFrame: {} }
}))
vi.mock('../../startup/profile-startup/profile-ui-windows', () => ({
  getProfileUIWindows: () => [{ webContents: frames.primary }, { webContents: frames.auxiliary }]
}))

it('permits registered UI main frames including auxiliary windows, not guests or stale senders', () => {
  expect(
    isRegisteredProfileUiMainFrame({
      sender: frames.primary,
      senderFrame: frames.primary.mainFrame
    })
  ).toBe(true)
  expect(
    isRegisteredProfileUiMainFrame({
      sender: frames.auxiliary,
      senderFrame: frames.auxiliary.mainFrame
    })
  ).toBe(true)
  expect(
    isRegisteredProfileUiMainFrame({
      sender: frames.guest,
      senderFrame: frames.guest.mainFrame
    })
  ).toBe(false)
  expect(
    isRegisteredProfileUiMainFrame({
      sender: frames.retired,
      senderFrame: frames.retired.mainFrame
    })
  ).toBe(false)
  expect(
    isRegisteredProfileUiMainFrame({
      sender: frames.primary,
      senderFrame: {}
    })
  ).toBe(false)
  expect(
    isRegisteredProfileUiMainFrame({
      sender: frames.primary,
      senderFrame: null
    })
  ).toBe(false)
})
