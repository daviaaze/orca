import { useMemo } from 'react'
import {
  buildNewTabAgentMenuRows,
  type HostChatAnswer
} from '../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { readChatProgram } from '@/lib/agent-session/launch/inventory/host-chat-program'
import type { NewTabAgentMenuModel } from './new-tab-agent-menu-model'

type SettledModel = Extract<NewTabAgentMenuModel, { state: 'settled' }>

export function useAgentMenuRowModel({
  base,
  loading,
  settings,
  chatAgents,
  input,
  hostStatuses,
  answerFor,
  unresolvedTarget,
  executionHostId,
  hostPlatform,
  offerAgentSetup
}: {
  base: Omit<SettledModel, 'state' | 'rows'>
  loading: boolean
  settings: Parameters<typeof buildNewTabAgentMenuRows>[0]['settings']
  chatAgents: TuiAgent[]
  input: Parameters<typeof readChatProgram>[2]
  hostStatuses: Parameters<typeof readChatProgram>[0]
  answerFor: (agent: TuiAgent) => HostChatAnswer
  unresolvedTarget: boolean
  executionHostId: SettledModel['rows'][number]['executionHostId']
  hostPlatform: Parameters<typeof buildNewTabAgentMenuRows>[0]['hostPlatform']
  offerAgentSetup?: boolean
}) {
  const { detectedIds } = base.detection
  const rows = useMemo(
    () =>
      buildNewTabAgentMenuRows({
        settings,
        detectedOnHost: detectedIds,
        chatAgents,
        chatProgram: (agent) =>
          unresolvedTarget ? 'unlearned' : readChatProgram(hostStatuses, agent, input, detectedIds),
        hostChatAnswer: answerFor,
        offerAgentSetup,
        hostPlatform
      }).map((row) => ({ ...row, executionHostId })),
    [
      answerFor,
      chatAgents,
      detectedIds,
      executionHostId,
      hostPlatform,
      hostStatuses,
      input,
      offerAgentSetup,
      settings,
      unresolvedTarget
    ]
  )
  const loadingModel: NewTabAgentMenuModel = {
    state: 'loading',
    placeholderCount: Math.max(chatAgents.length, detectedIds?.length ?? 0, 2)
  }
  const model: NewTabAgentMenuModel = loading ? loadingModel : { ...base, state: 'settled', rows }
  return { rows, model }
}
