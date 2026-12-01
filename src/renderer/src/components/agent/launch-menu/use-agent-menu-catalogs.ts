import { useMemo } from 'react'
import { nativeChatPreferenceFor } from '../../../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import * as ExecutionHost from '../../../../../shared/execution-host/execution-host'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/chat-provider-agents'
import {
  readHostStructuredAgents,
  type HostStructuredAgentsStatuses
} from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import type { HostStructuredAgentAvailability } from '@/runtime/native-chat/agent-catalogs/host-structured-agent-availability'

export function useAgentMenuCatalogs(
  availability: HostStructuredAgentAvailability | null,
  executionHostId: string,
  hostStatuses: HostStructuredAgentsStatuses,
  settings: Parameters<typeof nativeChatPreferenceFor>[0]
) {
  const version = useHostStructuredAgentsVersion()
  return useMemo(() => {
    const roster = availability?.state === 'received' ? [...availability.byAgent.keys()] : undefined
    const localCatalog =
      executionHostId === ExecutionHost.LOCAL_EXECUTION_HOST_ID && roster
        ? roster
        : readHostStructuredAgents(ExecutionHost.LOCAL_EXECUTION_HOST_ID, hostStatuses)?.map(
            ({ agent }) => agent
          )
    const hostCatalog =
      roster ?? readHostStructuredAgents(executionHostId, hostStatuses)?.map(({ agent }) => agent)
    const chatAgents = [
      ...new Set([
        'claude',
        'codex',
        ...(localCatalog ?? []),
        ...(hostCatalog ?? []),
        ...Object.keys(settings?.nativeChatProviders ?? {})
          .filter(isTuiAgent)
          .filter((agent) => nativeChatPreferenceFor(settings, agent))
      ])
    ].filter(isTuiAgent)
    return { roster, chatAgents, version }
  }, [availability, executionHostId, hostStatuses, settings, version])
}
