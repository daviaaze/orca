// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import {
  createOrcaProfileActionHandlers,
  type OrcaProfileActionState
} from './orca-profile-action-handlers'
import type { OrcaProfileRefusal } from '../../../../../shared/orca-profiles/profile-action-result'

const api = vi.hoisted(() => ({
  createLocal: vi.fn(),
  renameProfile: vi.fn(),
  deleteProfile: vi.fn(),
  switchProfile: vi.fn(),
  transferProject: vi.fn()
}))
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
  state = {
    orcaProfileCreating: false,
    activeOrcaProfileId: 'A',
    orcaProfileSwitching: false,
    orcaProfileFailure: null,
    orcaProfileFailureOperation: null,
    orcaProfileRetryTargetId: null,
    orcaProfileFailureRequestId: null,
    orcaProfileBrowserPaused: false,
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
