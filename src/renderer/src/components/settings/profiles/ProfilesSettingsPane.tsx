import { useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { ProfileScope } from '@/components/orca-profiles/ProfileScope'
import { requestProfileCreation } from '@/components/orca-profiles/ProfileCreateDialogHost'
import type { OrcaProfileSummary } from '../../../../../shared/orca-profiles/orca-profiles'
import { ProfileDeleteDialog } from './ProfileDeleteDialog'
import { ProfileNameDialog, type ProfileNameDialogTarget } from './ProfileNameDialog'
import { ProfileSettingsRow } from './ProfileSettingsRow'

/** Settings → Profiles: every profile of this data folder, with the actions the switcher menu has no room for. */
export function ProfilesSettingsPane(): React.JSX.Element {
  const t = useTranslate()
  const profiles = useAppStore((s) => s.orcaProfiles)
  const switching = useAppStore((s) => s.orcaProfileSwitching)
  const [nameTarget, setNameTarget] = useState<ProfileNameDialogTarget | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<OrcaProfileSummary | null>(null)
  const [switchingToId, setSwitchingToId] = useState<string | null>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const createButton = useRef<HTMLButtonElement | null>(null)
  const renamedId = nameTarget?.kind === 'rename' ? nameTarget.profile.id : null
  const returnFocusTo = (): HTMLButtonElement | null =>
    opener.current?.isConnected ? opener.current : createButton.current
  const switchTo = (profileId: string): void => {
    setSwitchingToId(profileId)
    // On success every window reloads into the profile, this pane included.
    void useAppStore
      .getState()
      .switchOrcaProfile(profileId)
      .finally(() => setSwitchingToId(null))
  }
  return (
    <div className="space-y-3">
      <ProfileScope />
      <div className="flex min-h-6 items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {t('orcaProfiles.manage.listCaption', 'Profiles in this Orca')}
        </span>
        <Button
          ref={createButton}
          type="button"
          variant="outline"
          size="xs"
          disabled={switching}
          onClick={(event) => requestProfileCreation(event.currentTarget)}
        >
          <Plus />
          {t('orcaProfiles.switcher.new', 'New profile')}
        </Button>
      </div>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {switchingToId &&
          t('profileUx.switchingTo', 'Switching to {{name}}', {
            name: profiles.find((profile) => profile.id === switchingToId)?.name ?? ''
          })}
      </div>
      <div
        role="group"
        aria-label={t('profileUx.profiles', 'Profiles')}
        className="divide-y divide-border rounded-lg border border-border bg-card"
      >
        {profiles.map((profile) => (
          <ProfileSettingsRow
            key={profile.id}
            profile={profile}
            profiles={profiles}
            switchingToId={switchingToId}
            onSwitch={switchTo}
            onRename={(target, trigger) => {
              opener.current = trigger
              useAppStore.setState({
                orcaProfileFailure: null,
                orcaProfileFailureOperation: 'rename',
                orcaProfileFailureRequestId: null,
                orcaProfileRetryTargetId: target.id
              })
              setNameTarget({ kind: 'rename', profile: target })
            }}
            onDelete={(target, trigger) => {
              opener.current = trigger
              useAppStore.setState({
                orcaProfileFailure: null,
                orcaProfileFailureOperation: 'delete',
                orcaProfileFailureRequestId: null,
                orcaProfileRetryTargetId: target.id
              })
              setDeleteTarget(target)
            }}
          />
        ))}
      </div>
      <ProfileNameDialog
        target={nameTarget}
        takenNames={profiles
          .filter((profile) => profile.id !== renamedId)
          .map((profile) => profile.name)}
        onClose={() => setNameTarget(null)}
        returnFocusTo={returnFocusTo}
      />
      <ProfileDeleteDialog
        profile={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        returnFocusTo={returnFocusTo}
      />
    </div>
  )
}
