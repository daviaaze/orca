import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { ProfileActionErrorDialog } from './ProfileActionErrorDialog'
import { ProfileBrowserPaused } from './ProfileBrowserPaused'
import { ProfileCreateDialogHost } from './ProfileCreateDialogHost'
import { holdProfileInput } from '../../../../shared/orca-profiles/profile-input-hold'
import { ProfileSwitchDialog } from './ProfileSwitchDialog'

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
  const requestId = progress?.requestId
  useEffect(() => {
    setSlow(false)
    if (startedAt === undefined) {
      return
    }
    const timer = window.setTimeout(
      () => setSlow(true),
      Math.max(0, 5_000 - (Date.now() - startedAt))
    )
    return () => window.clearTimeout(timer)
  }, [startedAt, requestId])
  const pending = progress !== null || (arrival !== null && !restorationReady)
  useEffect(() => {
    if (!pending) {
      return
    }
    return holdProfileInput('renderer-profile-overlay')
  }, [pending])
  const phase =
    progress?.phase === 'recovery'
      ? t(
          'profileUx.recoveryRequired',
          'The switch could not finish safely. Restart Orca to continue.'
        )
      : progress?.phase === 'canceling'
        ? t('profileUx.restoring', 'Canceling the switch and restoring your profile…')
        : progress?.phase === 'restoring'
          ? t(
              'profileUx.restoringAfterFailure',
              'Restoring your profile after an interrupted switch…'
            )
          : progress?.phase === 'browser-retiring'
            ? t(
                'profileUx.browserRetiring',
                'Switching the browser. Cancel is unavailable once browser pages are closing.'
              )
            : !progress || progress.phase === 'opening'
              ? t('profileUx.opening', 'Opening {{name}}', {
                  name: progress?.name ?? arrival ?? ''
                })
              : progress.phase === 'saving'
                ? t('profileUx.saving', 'Saving the session')
                : t('profileUx.browser', 'Preparing the browser')
  return (
    <>
      <ProfileBrowserPaused />
      <ProfileCreateDialogHost />
      {pending && (
        <ProfileSwitchDialog
          key={progress?.requestId ?? PROFILE_ARRIVAL_KEY}
          progress={progress}
          name={progress ? progress.name : (arrival ?? '')}
          phase={phase}
          slow={slow}
        />
      )}
      <ProfileActionErrorDialog />
    </>
  )
}
