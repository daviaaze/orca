import { useRef } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { MenuItemBlockedReason } from '@/components/ui/menu-item-blocked-reason'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { ProfileAvatar } from '@/components/orca-profiles/ProfileAvatar'
import { profileFailureText } from '@/components/orca-profiles/profile-failure-text'
import { orcaProfileDeleteBlockedReason } from '../../../../../shared/orca-profiles/orca-profile-edits'
import type { OrcaProfileSummary } from '../../../../../shared/orca-profiles/orca-profiles'
import { ServerListRow, ServerRowChip } from '../host-rows/ServerListRow'

export function ProfileSettingsRow({
  profile,
  profiles,
  switchingToId,
  onSwitch,
  onRename,
  onDelete
}: {
  profile: OrcaProfileSummary
  profiles: OrcaProfileSummary[]
  switchingToId: string | null
  onSwitch: (id: string) => void
  onRename: (profile: OrcaProfileSummary, opener: HTMLButtonElement | null) => void
  onDelete: (profile: OrcaProfileSummary, opener: HTMLButtonElement | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const activeId = useAppStore((s) => s.activeOrcaProfileId)
  const opened = useAppStore((s) => s.orcaProfilesOpenedThisRun)
  const switching = useAppStore((s) => s.orcaProfileSwitching)
  const paused = useAppStore((s) => s.orcaProfileBrowserPaused)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const blocked = orcaProfileDeleteBlockedReason(profile, activeId, opened)
  const reason = blocked
    ? profileFailureText({ status: 'refused', code: `orca_profile_delete_blocked_${blocked}` }, t)
    : null
  const alternate = profiles.find((item) => item.id !== activeId)
  const actionProfile = blocked === 'active' ? alternate : blocked === 'signed-in' ? profile : null
  const deleteLabel = t('orcaProfiles.manage.delete', 'Delete…')
  return (
    <ServerListRow
      name={profile.name}
      icon={<ProfileAvatar profile={profile} profiles={profiles} />}
      chips={
        profile.id === activeId ? (
          <ServerRowChip>{t('orcaProfiles.manage.activeChip', 'Active')}</ServerRowChip>
        ) : null
      }
      meta={
        paused ? (
          <span>
            {t(
              'profileUx.browserPaused',
              'The in-app browser is paused after a failed profile switch. Restart Orca to use it again.'
            )}
          </span>
        ) : profile.cloud ? (
          <span className="truncate" title={profile.cloud.email}>
            {t('orcaProfiles.manage.signedInAs', 'Signed in as {{email}}', {
              email: profile.cloud.email
            })}
          </span>
        ) : null
      }
      status={null}
      primaryAction={
        profile.id === activeId ? null : (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={switching || paused}
            aria-label={t('profileUx.switchTo', 'Switch to {{name}}', { name: profile.name })}
            aria-busy={switchingToId === profile.id}
            onClick={() => onSwitch(profile.id)}
          >
            {switchingToId === profile.id && <LoadingSpinner className="size-3" />}
            {t('orcaProfiles.manage.switch', 'Switch')}
          </Button>
        )
      }
      menuTriggerRef={trigger}
      menuDisabled={switching}
      menuItems={
        <>
          <DropdownMenuItem onSelect={() => onRename(profile, trigger.current)}>
            <Pencil />
            {t('orcaProfiles.manage.rename', 'Rename…')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <MenuItemBlockedReason
            reason={reason}
            label={deleteLabel}
            side="left"
            render={(props) => (
              <DropdownMenuItem
                {...props}
                variant="destructive"
                onSelect={() => onDelete(profile, trigger.current)}
              >
                <Trash2 />
                {deleteLabel}
              </DropdownMenuItem>
            )}
          />
          {blocked && (
            <DropdownMenuItem
              aria-disabled={blocked === 'default'}
              className="max-w-72 flex-col items-start whitespace-normal"
              onSelect={(event) => {
                if (blocked === 'restart-required') {
                  void window.api.app.restart()
                } else if (actionProfile) {
                  onSwitch(actionProfile.id)
                } else {
                  event.preventDefault()
                }
              }}
            >
              <span>{reason}</span>
              {blocked === 'restart-required' ? (
                <span className="mt-1 font-medium">{t('profileUx.restart', 'Restart Orca')}</span>
              ) : actionProfile ? (
                <span className="mt-1 font-medium">
                  {t('profileUx.switchTo', 'Switch to {{name}}', { name: actionProfile.name })}
                </span>
              ) : null}
            </DropdownMenuItem>
          )}
        </>
      }
    />
  )
}
