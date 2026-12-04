// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createElement } from 'react'
import { useAppStore } from '@/store'
import { createOrcaProfilesSlice } from './create-orca-profiles-slice'
import { registerOrcaProfileSwitchIpcBridge } from '../../../components/orca-profiles/orca-profile-auth-ipc-bridge'
import { ProfileBrowserPaused } from '../../../components/orca-profiles/ProfileBrowserPaused'
import { ProfileActionErrorDialog } from '../../../components/orca-profiles/ProfileActionErrorDialog'
import type { AppState } from '../../types'
import type { OrcaProfileListResult } from '../../../../../shared/orca-profiles/orca-profiles'
import {
  createOrcaProfileActionHandlers,
  type OrcaProfileActionState
} from './orca-profile-action-handlers'
import type {
  OrcaProfileRefusal,
  SwitchOrcaProfileResult
} from '../../../../../shared/orca-profiles/profile-action-result'

const api = vi.hoisted(() => ({
  createLocal: vi.fn(),
  renameProfile: vi.fn(),
  deleteProfile: vi.fn(),
  switchProfile: vi.fn(),
  transferProject: vi.fn(),
  list: vi.fn(),
  authStatus: vi.fn(),
  onBrowserPausedChanged: vi.fn(),
  resolveBrowserBlocker: vi.fn()
}))
vi.mock('@/store', async () => {
  // The hoisted mock must create its store before static renderer imports resolve.
  const { create } = await import('zustand')
  return { useAppStore: create(() => ({})) }
})
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))

let root: Root | undefined
const unsubs: (() => void)[] = []
afterEach(async () => {
  for (const unsub of unsubs.splice(0)) {
    unsub()
  }
  await act(async () => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})
let state: OrcaProfileActionState
const actions = createOrcaProfileActionHandlers(
  (update) => {
    state = { ...state, ...update }
  },
  () => state
)
beforeEach(() => {
  Object.defineProperty(window, 'api', { configurable: true, value: { orcaProfiles: api } })
  for (const method of Object.values(api)) {
    method.mockReset()
  }
  api.onBrowserPausedChanged.mockReturnValue(() => {})
  state = {
    orcaProfileCreating: false,
    activeOrcaProfileId: 'A',
    orcaProfileSwitching: false,
    orcaProfileFailure: null,
    orcaProfileFailureOperation: null,
    orcaProfileRetryTargetId: null,
    orcaProfileFailureRequestId: null,
    orcaProfileBrowserPaused: false,
    orcaProfileBrowserPauseRevision: 0,
    orcaProfiles: [],
    orcaProfileProgress: null,
    fetchOrcaProfileAuthStatus: vi.fn().mockResolvedValue(null)
  }
})

it('does not put a late switch refusal into the newer rename dialog', async () => {
  const pending = Promise.withResolvers<OrcaProfileRefusal>()
  api.switchProfile.mockReturnValue(pending.promise)
  const switching = actions.switchOrcaProfile('B')
  api.renameProfile.mockResolvedValue({ status: 'refused', code: 'invalid_orca_profile_name' })
  await actions.renameOrcaProfile('A', 'new name')
  pending.resolve({
    status: 'refused',
    code: 'orca_browser_profile_switch_protected_state',
    pages: [{ id: 'opaque', title: 'Draft' }]
  })
  await switching
  expect(state.orcaProfileFailureOperation).toBe('rename')
  expect(state.orcaProfileFailure?.code).toBe('invalid_orca_profile_name')
})

it('does not replace a newer delete refusal with an earlier create failure', async () => {
  const pending = Promise.withResolvers<OrcaProfileRefusal>()
  api.createLocal.mockReturnValue(pending.promise)
  const creating = actions.createLocalOrcaProfile('C')
  api.deleteProfile.mockResolvedValue({
    status: 'refused',
    code: 'orca_profile_delete_blocked_default'
  })
  await actions.deleteOrcaProfile('A')
  pending.resolve({ status: 'refused', code: 'unknown_profile_error' })
  await creating
  expect(state.orcaProfileFailureOperation).toBe('delete')
  expect(state.orcaProfileFailure?.code).toBe('orca_profile_delete_blocked_default')
})

it('does not turn a clean user cancellation into an error dialog', async () => {
  api.switchProfile.mockResolvedValue({ status: 'refused', code: 'orca_profile_switch_canceled' })
  await actions.switchOrcaProfile('B')
  expect(state.orcaProfileSwitching).toBe(false)
  expect(state.orcaProfileFailure).toBeNull()
})

it('does not clear authoritative browser restart state with an older refusal snapshot', async () => {
  const pending = Promise.withResolvers<OrcaProfileRefusal>()
  api.switchProfile.mockReturnValue(pending.promise)
  const switching = actions.switchOrcaProfile('B')
  state = { ...state, orcaProfileBrowserPaused: true }
  pending.resolve({
    status: 'refused',
    code: 'orca_browser_profile_switch_pending',
    browserPaused: false
  })
  await switching
  expect(state.orcaProfileBrowserPaused).toBe(true)
})

async function mountPauseConsumers(): Promise<(paused: boolean) => void> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useAppStore.setState(
    createOrcaProfilesSlice(useAppStore.setState, useAppStore.getState, useAppStore) as AppState,
    true
  )
  useAppStore.setState({ activeOrcaProfileId: 'A' })
  registerOrcaProfileSwitchIpcBridge(unsubs)
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(
      createElement(
        'div',
        null,
        createElement(ProfileBrowserPaused),
        createElement(ProfileActionErrorDialog)
      )
    )
  })
  return api.onBrowserPausedChanged.mock.calls[0][0]
}

it('removes recovered pause UI without reload despite a late list and failed switch', async () => {
  const restart = vi.fn()
  Object.defineProperty(window, 'api', { value: { orcaProfiles: api, app: { restart } } })
  const emit = await mountPauseConsumers()
  const list = Promise.withResolvers<OrcaProfileListResult>()
  api.list.mockReturnValue(list.promise)
  api.authStatus.mockResolvedValue(null)
  const failure = Promise.withResolvers<OrcaProfileRefusal>()
  api.switchProfile.mockReturnValue(failure.promise)
  let switching: Promise<SwitchOrcaProfileResult | null> = Promise.resolve(null)
  let listing: Promise<void> = Promise.resolve()
  await act(async () => {
    emit(true)
    listing = useAppStore.getState().fetchOrcaProfiles()
    switching = useAppStore.getState().switchOrcaProfile('B')
    useAppStore.setState({
      orcaProfileFailure: {
        status: 'refused',
        code: 'orca_browser_profile_rollback_failed_restart_required',
        browserPaused: true
      }
    })
  })
  expect(document.body.textContent).toContain('Restart Orca')
  await act(async () => emit(false))
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(document.body.textContent).not.toContain('Restart Orca')
  await act(async () => {
    list.resolve({
      activeProfileId: 'A',
      profiles: [],
      multiProfileUi: true,
      openedThisRunProfileIds: ['A'],
      browserPaused: true
    })
    failure.resolve({
      status: 'refused',
      code: 'orca_browser_profile_rollback_failed_restart_required',
      browserPaused: true
    })
    await Promise.all([listing, switching])
  })
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(document.body.textContent).not.toContain('Restart Orca')
  const blocker = Promise.withResolvers<OrcaProfileRefusal>()
  api.resolveBrowserBlocker.mockReturnValue(blocker.promise)
  await act(async () => {
    useAppStore.setState({
      orcaProfileFailure: {
        status: 'refused',
        code: 'orca_browser_profile_switch_protected_state',
        pages: [{ id: 'draft', title: 'Unsaved draft' }]
      }
    })
  })
  await act(async () => {
    const show = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === 'Show tab'
    )
    expect(show).toBeDefined()
    show?.click()
  })
  api.switchProfile.mockResolvedValue({
    status: 'refused',
    code: 'orca_profile_window_checkpoint_failed'
  })
  await act(async () => {
    await useAppStore.getState().switchOrcaProfile('C')
    emit(false)
    blocker.resolve({
      status: 'refused',
      code: 'orca_browser_profile_rollback_failed_restart_required',
      browserPaused: true
    })
  })
  expect(document.body.textContent).toContain('Orca could not save the current session')
  expect(restart).not.toHaveBeenCalled()
})

it('keeps newer pause protection when an older healthy list and refusal arrive', async () => {
  const restart = vi.fn()
  Object.defineProperty(window, 'api', { value: { orcaProfiles: api, app: { restart } } })
  const emit = await mountPauseConsumers()
  const list = Promise.withResolvers<OrcaProfileListResult>()
  const failure = Promise.withResolvers<OrcaProfileRefusal>()
  api.list.mockReturnValue(list.promise)
  api.authStatus.mockResolvedValue(null)
  api.switchProfile.mockReturnValue(failure.promise)
  await act(async () => {
    const listing = useAppStore.getState().fetchOrcaProfiles()
    const switching = useAppStore.getState().switchOrcaProfile('B')
    emit(true)
    list.resolve({
      activeProfileId: 'A',
      profiles: [],
      multiProfileUi: true,
      openedThisRunProfileIds: ['A'],
      browserPaused: false
    })
    failure.resolve({
      status: 'refused',
      code: 'orca_browser_profile_switch_pending',
      browserPaused: false
    })
    await Promise.all([listing, switching])
  })
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('browser is paused')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Restart Orca')
  expect(restart).not.toHaveBeenCalled()
})
