import React, { useState } from 'react'
import { Loader2, Plus, UserRoundCog } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import {
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuLabel
} from '@/components/ui/dropdown-menu'
import { requestProfileCreation } from './ProfileCreateDialogHost'
import { ProfileAvatar } from './ProfileAvatar'

/**
 * The profile list (radio, active one marked) plus "New profile", as dropdown rows. Shared by the app
 * rail's account menu and the classic sidebar footer, so switching is reachable whether or not the
 * experimental rail is on (existing profiles default it off).
 */
export function ProfileSwitcherMenuItems(): React.JSX.Element {
  const t = useTranslate()
  const profiles = useAppStore((s) => s.orcaProfiles)
  const activeProfileId = useAppStore((s) => s.activeOrcaProfileId)
  const switching = useAppStore((s) => s.orcaProfileSwitching)
  const creating = useAppStore((s) => s.orcaProfileCreating)
  const paused = useAppStore((s) => s.orcaProfileBrowserPaused)
  const [switchingToId, setSwitchingToId] = useState<string | null>(null)

  const handleSwitch = (profileId: string): void => {
    if (profileId === activeProfileId || switching) {
      return
    }
    setSwitchingToId(profileId)
    void useAppStore
      .getState()
      .switchOrcaProfile(profileId)
      .finally(() => setSwitchingToId(null))
  }

  const handleCreate = (event: Event): void => {
    if (creating || switching) {
      return
    }
    const item = event.currentTarget
    const triggerId =
      item instanceof HTMLElement
        ? item.closest('[role="menu"]')?.getAttribute('aria-labelledby')
        : null
    requestProfileCreation(triggerId ? document.getElementById(triggerId) : null)
  }

  return (
    <>
      <DropdownMenuLabel>{t('profileUx.profiles', 'Profiles')}</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        aria-label={t('profileUx.profiles', 'Profiles')}
        value={activeProfileId ?? undefined}
        onValueChange={handleSwitch}
      >
        {profiles.map((profile) => (
          <DropdownMenuRadioItem
            key={profile.id}
            value={profile.id}
            disabled={switching || paused}
            aria-label={t('profileUx.switchTo', 'Switch to {{name}}', { name: profile.name })}
          >
            <ProfileAvatar profile={profile} profiles={profiles} />
            <span className="min-w-0">
              <span className="block truncate" title={profile.name}>
                {profile.name}
              </span>
              {paused && profile.id !== activeProfileId && (
                <span className="block whitespace-normal text-2xs text-muted-foreground">
                  {t(
                    'profileUx.browserPaused',
                    'The in-app browser is paused after a failed profile switch. Restart Orca to use it again.'
                  )}
                </span>
              )}
            </span>
            {switchingToId === profile.id ? (
              <Loader2
                className="ml-auto size-3.5 shrink-0 animate-spin"
                aria-label={t('orcaProfiles.switcher.switching', 'Switching…')}
              />
            ) : null}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      <DropdownMenuItem disabled={creating || switching} onSelect={handleCreate}>
        {creating ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
        {t('orcaProfiles.switcher.new', 'New profile')}
      </DropdownMenuItem>
      <DropdownMenuItem
        onSelect={() => {
          const state = useAppStore.getState()
          state.openSettingsTarget({ pane: 'profiles', repoId: null })
          state.openSettingsPage()
        }}
      >
        <UserRoundCog className="size-3.5" />
        {t('orcaProfiles.switcher.manage', 'Manage profiles…')}
      </DropdownMenuItem>
    </>
  )
}
