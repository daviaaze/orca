import React, { useState } from 'react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError, DialogWarning } from '@/components/ui/dialog-parts'
import type { OrcaProfileSummary } from '../../../../../shared/orca-profiles/orca-profiles'
import { ProfileScope } from '@/components/orca-profiles/ProfileScope'
import { profileFailureText } from '@/components/orca-profiles/profile-failure-text'
import { AlertTriangle } from 'lucide-react'

export function ProfileDeleteDialog({
  profile,
  onClose,
  returnFocusTo
}: {
  profile: OrcaProfileSummary | null
  onClose: () => void
  returnFocusTo?: () => HTMLElement | null
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const failure = useAppStore((s) =>
    s.orcaProfileFailureOperation === 'delete' && s.orcaProfileRetryTargetId === profile?.id
      ? s.orcaProfileFailure
      : null
  )
  // The name stays in the title while the dialog closes.
  const [shown, setShown] = useState(profile)
  if (profile && profile !== shown) {
    setShown(profile)
  }

  const confirm = async (): Promise<void> => {
    if (!profile) {
      return
    }
    setBusy(true)
    const deleted = await useAppStore.getState().deleteOrcaProfile(profile.id)
    setBusy(false)
    if (deleted) {
      onClose()
    }
  }

  return (
    <Dialog open={profile !== null} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        size="form"
        busy={busy}
        initialFocus="cancel"
        onCloseAutoFocus={(event) => {
          const opener = returnFocusTo?.()
          if (opener?.isConnected) {
            event.preventDefault()
            opener.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t('orcaProfiles.manage.deleteTitle', 'Delete profile “{{name}}”?', {
              name: shown?.name ?? ''
            })}
          </DialogTitle>
          <DialogDescription>
            {t(
              'orcaProfiles.manage.deleteDescription',
              'Orca deletes this profile’s project list, settings and in-app browser data from this computer. Project folders and worktrees stay on disk. This cannot be undone.'
            )}
          </DialogDescription>
        </DialogHeader>
        <ProfileScope />
        <DialogWarning className="flex items-start">
          <AlertTriangle className="mt-0.5 mr-2 size-4 shrink-0" aria-hidden />
          <span>
            {t(
              'profileUx.terminalsWarning',
              'Background terminals are shared and are not stopped when a profile is deleted.'
            )}
          </span>
        </DialogWarning>
        {failure && <DialogError>{profileFailureText(failure, t)}</DialogError>}
        <DialogFooter>
          <DialogCancel />
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() => void confirm()}
          >
            {busy
              ? t('profileUx.deleting', 'Deleting…')
              : t('orcaProfiles.manage.deleteConfirm', 'Delete profile')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
