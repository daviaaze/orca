import { useShallow } from 'zustand/react/shallow'
import { useAppStateView } from '@/store/retained-views/app-state-view'
import { readRuntimeStatusesForView } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  buildRouteInputForStatuses,
  type ProspectiveWorkspace
} from '@/lib/agent-session/launch/routing/agent-launch-route-input'

export function useAgentMenuRouteInputs(
  workspace: ProspectiveWorkspace,
  launchCwd?: string | null
) {
  const view = useAppStateView()
  const state = view.getState()
  const hostStatuses = readRuntimeStatusesForView(view)
  const selectInput = useShallow((state: Parameters<typeof buildRouteInputForStatuses>[0]) =>
    buildRouteInputForStatuses(state, hostStatuses, { agent: 'claude', workspace })
  )
  const input = selectInput(state)
  const selectAnswerContext = useShallow(
    (state: Parameters<typeof buildRouteInputForStatuses>[0]) =>
      launchCwd
        ? buildRouteInputForStatuses(state, hostStatuses, {
            agent: 'claude',
            workspace,
            tuiCustomization: { cwd: launchCwd }
          })
        : input
  )
  return {
    input,
    answerContext: selectAnswerContext(state),
    hostStatuses,
    desktopSettings: state.settings
  }
}
