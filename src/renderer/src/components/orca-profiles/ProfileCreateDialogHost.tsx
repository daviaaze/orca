import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import {
  ProfileNameDialog,
  type ProfileNameDialogTarget
} from '@/components/settings/profiles/ProfileNameDialog'
import { nextNewProfileName } from './new-profile-name'

const CREATE_PROFILE_EVENT = 'orca-profile-create'

export function requestProfileCreation(returnFocusTo: HTMLElement | null): void {
  window.dispatchEvent(new CustomEvent(CREATE_PROFILE_EVENT, { detail: returnFocusTo }))
}

export function ProfileCreateDialogHost(): React.JSX.Element {
  const t = useTranslate()
  const profiles = useAppStore((s) => s.orcaProfiles)
  const [target, setTarget] = useState<ProfileNameDialogTarget | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const open = (event: Event): void => {
      if (!(event instanceof CustomEvent)) {
        return
      }
      opener.current =
        event.detail instanceof HTMLElement
          ? event.detail
          : document.querySelector<HTMLButtonElement>('button[data-profile-trigger]')
      const state = useAppStore.getState()
      if (state.orcaProfileCreating || state.orcaProfileSwitching) {
        return
      }
      useAppStore.setState({
        orcaProfileFailure: null,
        orcaProfileFailureOperation: 'create',
        orcaProfileFailureRequestId: null,
        orcaProfileRetryTargetId: null
      })
      setTarget({
        kind: 'create',
        suggestedName: nextNewProfileName(
          state.orcaProfiles.map((profile) => profile.name),
          t('orcaProfiles.switcher.defaultName', 'New Profile'),
          (number) =>
            t('orcaProfiles.switcher.defaultNameNumbered', 'New Profile {{number}}', { number })
        )
      })
    }
    window.addEventListener(CREATE_PROFILE_EVENT, open)
    return () => window.removeEventListener(CREATE_PROFILE_EVENT, open)
  }, [t])
  return (
    <ProfileNameDialog
      target={target}
      takenNames={profiles.map((profile) => profile.name)}
      onClose={() => {
        setTarget(null)
        useAppStore.setState({ orcaProfileFailure: null, orcaProfileFailureRequestId: null })
      }}
      returnFocusTo={() => opener.current}
    />
  )
}
