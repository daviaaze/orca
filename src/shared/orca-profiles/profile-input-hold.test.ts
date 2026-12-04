// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { holdProfileInput } from './profile-input-hold'

const releases: (() => void)[] = []
afterEach(() => {
  for (const release of releases.splice(0)) {
    release()
  }
  document.body.replaceChildren()
  vi.resetModules()
})

it.each([false, true])(
  'fences existing and future portals across independent owners, reverse release=%s',
  async (reverse) => {
    document.body.innerHTML =
      '<main id="root"><input></main><div id="modal"><input></div><div id="critical" data-orca-profile-switch-surface><button>Cancel</button></div>'
    const root = document.getElementById('root')!
    const modal = document.getElementById('modal')!
    const critical = document.getElementById('critical')!
    const before = document.createElement('section')
    before.inert = true
    document.body.append(before)
    const first = holdProfileInput('preload')!
    releases.push(first)
    vi.resetModules()
    // Reloading the module models preload's separate JS world sharing this document.
    const isolated = await import('./profile-input-hold')
    const second = isolated.holdProfileInput('renderer')!
    releases.push(second)
    const portal = document.createElement('aside')
    portal.innerHTML = '<button>Ordinary toast action</button>'
    document.body.append(portal)
    await expect.poll(() => portal.inert).toBe(true)
    expect(root.inert).toBe(true)
    expect(modal.inert).toBe(true)
    expect(critical.inert).not.toBe(true)
    const earlier = reverse ? second : first
    const later = reverse ? first : second
    earlier()
    expect(modal.inert).toBe(true)
    later()
    expect(root.inert).toBe(false)
    expect(modal.inert).toBe(false)
    expect(portal.inert).toBe(false)
    expect(before.inert).toBe(true)
  }
)

it('fences portals without a root and restores a detached draft before it can be mounted later', async () => {
  const portal = document.createElement('div')
  portal.innerHTML = '<input value="kept draft">'
  document.body.append(portal)
  const release = holdProfileInput('preload')
  if (release) {
    releases.push(release)
  }
  expect(portal.inert).toBe(true)
  portal.remove()
  await expect.poll(() => portal.inert).toBe(false)
  release?.()
  document.body.append(portal)
  expect(portal.inert).toBe(false)
  expect(portal.querySelector('input')?.value).toBe('kept draft')
})
