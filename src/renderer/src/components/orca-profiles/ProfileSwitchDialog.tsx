import { useState } from 'react'
import * as Dialog from 'radix-ui/dialog'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { OverlayFocusScope, useOverlayFocusScope } from '@/components/ui/use-overlay-focus-scope'
import { useTranslate } from '@/i18n/use-translate'
import type { OrcaProfileSwitchProgress } from '../../../../shared/orca-profiles/profile-action-result'
import { readProfileInputFocus } from '../../../../shared/orca-profiles/profile-input-hold'

/** Shares Radix's modal stack with open drafts, without closing or moving those dialogs. */
export function ProfileSwitchDialog({
  progress,
  name,
  phase,
  slow
}: {
  progress: OrcaProfileSwitchProgress | null
  name: string
  phase: string
  slow: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { ref, scope } = useOverlayFocusScope()
  const [previousFocus] = useState(
    () =>
      readProfileInputFocus() ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null)
  )
  const [canceling, setCanceling] = useState(false)
  return (
    <Dialog.Root open>
      <Dialog.Portal container={document.body}>
        <Dialog.Content
          ref={ref}
          data-orca-profile-switch-surface
          className="fixed inset-0 z-[200] flex items-center justify-center bg-background/95 outline-none"
          // A later ordinary modal remains inert; it must not disable this layer's pointer route.
          style={{ pointerEvents: 'auto' }}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onPointerDownOutside={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          onKeyDown={(event) => event.stopPropagation()}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            queueMicrotask(() => {
              if (previousFocus?.isConnected) {
                previousFocus.focus()
              }
            })
          }}
        >
          <OverlayFocusScope value={scope}>
            <div className="flex max-w-md flex-col items-center gap-3 p-6 text-center">
              <LoadingSpinner className="size-6" />
              <Dialog.Title asChild>
                <h2 className="text-base font-medium">
                  {name
                    ? t('profileUx.switchingTo', 'Switching to {{name}}', { name })
                    : t('profileUx.switching', 'Switching profiles')}
                </h2>
              </Dialog.Title>
              <Dialog.Description asChild>
                <div role="status" aria-live="polite" aria-atomic="true">
                  <p className="text-sm text-muted-foreground">{phase}</p>
                  {slow && progress?.phase !== 'recovery' && (
                    <p className="mt-3 text-xs text-muted-foreground">
                      {t(
                        'profileUx.stillWorking',
                        'Still working… Your session is being kept safe.'
                      )}
                    </p>
                  )}
                </div>
              </Dialog.Description>
              {progress?.phase === 'recovery' ? (
                <Button size="sm" onClick={() => void window.api.app.restart()}>
                  {t('profileUx.restart', 'Restart Orca')}
                </Button>
              ) : progress?.canCancel ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={canceling}
                  onClick={() => {
                    setCanceling(true)
                    void window.api.orcaProfiles
                      .cancelSwitch(progress.profileId, progress.requestId)
                      .catch((error: unknown) =>
                        console.warn('[profiles] Could not cancel switch:', error)
                      )
                      .finally(() => setCanceling(false))
                  }}
                >
                  {canceling
                    ? t('profileUx.canceling', 'Canceling…')
                    : t('profileUx.cancel', 'Cancel')}
                </Button>
              ) : null}
            </div>
          </OverlayFocusScope>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
