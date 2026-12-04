// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { getDefaultOnboardingState } from '../../../../shared/onboarding/onboarding-defaults'
import { FEATURE_TIP_SEEN_IDS } from '../../../../shared/feature-education/feature-tips'

vi.mock('../../store/index', async () => {
  // The hoisted store mock must exist before the hook's static imports resolve.
  const { create } = await import('zustand')
  return { useAppStore: create(() => ({})) }
})
vi.mock('../../lib/bot-catalog', () => ({
  useBotsEnabled: () => true,
  useHasBot: () => false
}))

beforeEach(() => {
  vi.resetModules()
  window.sessionStorage.clear()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      cli: { getInstallStatus: vi.fn().mockResolvedValue({ supported: false }) },
      onboarding: { getChatUiLaunchTipVariant: vi.fn().mockResolvedValue('none') }
    }
  })
})
afterEach(() => {
  cleanup()
  window.sessionStorage.clear()
})

it.each([
  { label: 'first arrival in seeded B', arrival: 'B', seeded: true, automaticTip: false },
  {
    label: 'B to pristine Personal return',
    arrival: 'Personal',
    seeded: false,
    automaticTip: false
  },
  {
    label: 'B to renamed first profile Work return',
    arrival: 'Work',
    seeded: false,
    automaticTip: false
  },
  {
    label: 'true cold startup in the first profile',
    arrival: null,
    seeded: false,
    automaticTip: true
  }
])('preserves education eligibility for $label', async ({ arrival, seeded, automaticTip }) => {
  if (arrival !== null) {
    window.sessionStorage.setItem('orca-profile-arrival', arrival)
  }
  // Reload the real hook and its arrival dependency to model a new renderer document.
  const { useOnboardingAndFeatureTips } = await import('./use-onboarding-and-feature-tips')
  const { useAppStore } = await import('../../store/index')
  const openModal = vi.fn()
  const markFeatureTipsSeen = vi.fn()
  useAppStore.setState({
    activeModal: 'none',
    settings: getDefaultSettings('/fixture-home'),
    persistedUIReady: true,
    featureTipsSeenIds: seeded ? [...FEATURE_TIP_SEEN_IDS] : [],
    featureInteractions: {},
    chatUiLaunchTipVariant: 'none',
    contextualToursAutoEligible: false,
    openModal,
    markFeatureTipsSeen,
    setChatUiLaunchTipVariant: vi.fn(),
    setContextualToursAutoEligible: vi.fn(),
    setContextualToursOnboardingVisible: vi.fn()
  })
  // The switch surface can consume its toast/overlay marker before onboarding hydration finishes.
  window.sessionStorage.removeItem('orca-profile-arrival')
  const { result } = renderHook(useOnboardingAndFeatureTips)
  await act(async () => {
    result.current.applyStartupOnboardingState({
      ...getDefaultOnboardingState(),
      closedAt: 1,
      outcome: 'dismissed'
    })
  })
  expect(result.current.shouldRender).toBe(false)
  if (automaticTip) {
    expect(openModal).toHaveBeenCalledWith('feature-tips', {
      source: 'app_open',
      tipId: 'bots-teammate'
    })
    expect(markFeatureTipsSeen).toHaveBeenCalledWith(['bots-teammate'])
  } else {
    expect(openModal).not.toHaveBeenCalled()
    expect(markFeatureTipsSeen).not.toHaveBeenCalled()
  }
  // Warm arrival must not suppress mandatory onboarding/setup.
  await act(async () => result.current.setOnboarding(getDefaultOnboardingState()))
  expect(result.current.shouldRender).toBe(true)
})
