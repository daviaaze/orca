import React from 'react'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { ProfileSwitcherMenuItems } from '@/components/orca-profiles/ProfileSwitcherMenuItems'
import { ProfileAvatar } from '@/components/orca-profiles/ProfileAvatar'

/**
 * Profile switcher for the classic sidebar footer, the layout used when the app rail is off. The rail's
 * account menu carries the same rows, but existing profiles default the (experimental) rail off, so
 * without this button most users had no way to reach the switcher at all: the footer's gear opens
 * Settings directly.
 */
export function SidebarProfileMenu(): React.JSX.Element | null {
  const t = useTranslate()
  const multiProfileUi = useAppStore((s) => s.orcaProfilesMultiProfileUi)
  const profiles = useAppStore((s) => s.orcaProfiles)
  const activeProfileId = useAppStore((s) => s.activeOrcaProfileId)
  const active = profiles.find((profile) => profile.id === activeProfileId)
  if (!multiProfileUi) {
    return null
  }
  const label = t('profileUx.identity', 'Profile: {{name}}', { name: active?.name ?? '' })
  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost-muted"
              size="xs"
              type="button"
              data-profile-trigger
              aria-label={label}
              title={label}
              className="min-w-0 max-w-40"
            >
              {active && <ProfileAvatar profile={active} profiles={profiles} />}
              <span className="truncate">{active?.name}</span>
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-52">
        <ProfileSwitcherMenuItems />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
