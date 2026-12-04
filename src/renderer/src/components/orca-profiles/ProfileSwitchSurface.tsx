import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { ProfileActionErrorDialog } from './ProfileActionErrorDialog'
import { ProfileBrowserPaused } from './ProfileBrowserPaused'
import { ProfileCreateDialogHost } from './ProfileCreateDialogHost'
import { holdProfileInput } from '../../../../shared/orca-profiles/profile-input-hold'

const PROFILE_ARRIVAL_KEY = 'orca-profile-arrival'

export function ProfileSwitchSurface(): React.JSX.Element {
  const t = useTranslate()
  const progress = useAppStore((s) => s.orcaProfileProgress)
  const hydrated = useAppStore((s) => s.hydrationSucceeded)
  const restorationReady = useAppStore((s) => s.terminalStartupRestorationReady)
  const activeName = useAppStore(
    (s) => s.orcaProfiles.find((p) => p.id === s.activeOrcaProfileId)?.name
  )
  const multiple = useAppStore((s) => s.orcaProfiles.length > 1)
  const [arrival, setArrival] = useState<string | null>(null)
  const [slow, setSlow] = useState(false)
  const [canceling, setCanceling] = useState(false)
  useEffect(() => {
    document.title = multiple && activeName ? `Orca (${activeName})` : 'Orca'
  }, [multiple, activeName])
  useEffect(() => {
    setArrival(window.sessionStorage.getItem(PROFILE_ARRIVAL_KEY))
  }, [])
  useEffect(() => {
    if (!arrival || !restorationReady) {
      return
    }
    window.sessionStorage.removeItem(PROFILE_ARRIVAL_KEY)
    setArrival(null)
    if (hydrated) {
      toast.success(t('profileUx.arrived', 'Now in {{name}}', { name: arrival }))
    }
  }, [arrival, hydrated, restorationReady, t])
  const startedAt = progress?.startedAt
  useEffect(() => {
    setSlow(false)
    setCanceling(false)
    if (startedAt === undefined) {
      return
    }
    const timer = window.setTimeout(
      () => setSlow(true),
      Math.max(0, 5_000 - (Date.now() - startedAt))
    )
    return () => window.clearTimeout(timer)
  }, [startedAt])
  const pending = progress !== null || (arrival !== null && !restorationReady)
  useEffect(() => {
    if (!pending) {
      return
    }
    return holdProfileInput('renderer-profile-overlay')
  }, [pending])
  const phase =
    !progress || progress.phase === 'opening'
      ? t('profileUx.opening', 'Opening {{name}}', { name: progress?.name ?? arrival ?? '' })
      : progress.phase === 'saving'
        ? t('profileUx.saving', 'Saving the session')
        : t('profileUx.browser', 'Preparing the browser')
  return (
    <>
      <ProfileBrowserPaused />
      <ProfileCreateDialogHost />
      {pending &&
        createPortal(
          <div className="fixed inset-0 z-[200] flex items-center justify-center bg-background/95">
            <div
              role="status"
              aria-live="polite"
              aria-atomic="true"
              aria-busy="true"
              className="flex max-w-md flex-col items-center gap-3 p-6 text-center"
            >
              <LoadingSpinner className="size-6" />
              <h2 className="text-base font-medium">
                {t('profileUx.switchingTo', 'Switching to {{name}}', {
                  name: progress?.name ?? arrival ?? ''
                })}
              </h2>
              <p className="text-sm text-muted-foreground">{phase}</p>
              {slow && (
                <p className="text-xs text-muted-foreground">
                  {t('profileUx.stillWorking', 'Still working… Your session is being kept safe.')}
                </p>
              )}
              {progress?.canCancel && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={canceling}
                  onClick={() => {
                    setCanceling(true)
                    void window.api.orcaProfiles
                      .cancelSwitch(progress.profileId)
                      .finally(() => setCanceling(false))
                  }}
                >
                  {canceling
                    ? t('profileUx.canceling', 'Canceling…')
                    : t('profileUx.cancel', 'Cancel')}
                </Button>
              )}
            </div>
          </div>,
          document.body
        )}
      <ProfileActionErrorDialog />
    </>
  )
}
