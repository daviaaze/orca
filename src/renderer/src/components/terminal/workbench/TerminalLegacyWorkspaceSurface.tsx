import { TerminalLegacyTerminalPanes } from './TerminalLegacyTerminalPanes'
import { TerminalLegacyBrowserPanes } from './TerminalLegacyBrowserPanes'
import { TerminalLegacyEditorSurface } from './TerminalLegacyEditorSurface'
import type { TerminalController } from './use-terminal-controller'

export function TerminalLegacyWorkspaceSurface({
  controller
}: {
  controller: TerminalController
}): React.JSX.Element | null {
  if (controller.effectiveActiveLayout || controller.anyMountedWorktreeHasLayout) {
    return null
  }
  return (
    <>
      <TerminalLegacyTerminalPanes controller={controller} />
      <TerminalLegacyBrowserPanes
        controller={{
          activeBrowserTabId: controller.activeBrowserTabId,
          activeTabType: controller.activeTabType,
          activeView: controller.activeView,
          browserTabsByWorktree: controller.browserTabsByWorktree,
          renderedActiveWorktreeId: controller.renderedActiveWorktreeId,
          workspaceSurfaces: controller.workspaceSurfaces
        }}
      />
      <TerminalLegacyEditorSurface
        controller={{
          activeTabType: controller.activeTabType,
          renderedActiveWorktreeId: controller.renderedActiveWorktreeId,
          worktreeFiles: controller.worktreeFiles
        }}
      />
    </>
  )
}
