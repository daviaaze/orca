import { useLatestHandler } from '@/lib/use-latest-handler'
import type { NativeChatComposerFieldProps } from '../../native-chat-composer-field-props'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import { NativeChatComposerDetails } from '../controls/NativeChatComposerDetails'
import { useNativeChatContextUsageSummary } from '../../usage/use-native-chat-context-usage-summary'

export function useNativeChatComposerFieldPresentation({
  onChoosePickerItem,
  onRemoveImageAttachment,
  onSend,
  onSteerPreview,
  terminalTabId,
  structuredTransport,
  isWorking,
  showWorkspaceDetails
}: Pick<
  NativeChatComposerFieldProps,
  'onChoosePickerItem' | 'onRemoveImageAttachment' | 'onSend' | 'onSteerPreview' | 'isWorking'
> & {
  terminalTabId: string
  structuredTransport: NativeChatStructuredComposerTransport | undefined
  showWorkspaceDetails: boolean
}) {
  const choosePickerItem = useLatestHandler(onChoosePickerItem)
  const removeImageAttachment = useLatestHandler(onRemoveImageAttachment)
  const send = useLatestHandler(onSend)
  const steerPreview = useLatestHandler(() => onSteerPreview?.())
  const contextUsage = useNativeChatContextUsageSummary(structuredTransport)
  const { worktreeId, runtimeEnvironmentId, pendingCreationId } = structuredTransport ?? {}
  const structured = structuredTransport !== undefined
  const workspaceTarget = structured
    ? { worktreeId, runtimeEnvironmentId: runtimeEnvironmentId ?? null, pendingCreationId }
    : undefined
  const workspaceFooter = showWorkspaceDetails ? (
    <NativeChatComposerDetails
      terminalTabId={terminalTabId}
      structuredTransport={workspaceTarget}
      isWorking={isWorking}
    />
  ) : undefined
  return {
    onChoosePickerItem: choosePickerItem,
    onRemoveImageAttachment: removeImageAttachment,
    onSend: send,
    onSteerPreview: onSteerPreview ? steerPreview : undefined,
    contextUsage,
    workspaceFooter
  }
}
