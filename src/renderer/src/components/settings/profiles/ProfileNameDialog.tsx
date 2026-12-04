import { useId, useState } from 'react'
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
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  normalizeOrcaProfileName,
  ORCA_PROFILE_NAME_MAX_LENGTH
} from '../../../../../shared/orca-profiles/orca-profile-edits'
import type { OrcaProfileSummary } from '../../../../../shared/orca-profiles/orca-profiles'
import { ProfileScope } from '@/components/orca-profiles/ProfileScope'
import { profileFailureText } from '@/components/orca-profiles/profile-failure-text'
import { Checkbox } from '@/components/ui/checkbox'

export type ProfileNameDialogTarget =
  | { kind: 'create'; suggestedName: string }
  | { kind: 'rename'; profile: OrcaProfileSummary }

/** Names a new profile or renames one; a name another profile already has is refused here, where it can be fixed. */
export function ProfileNameDialog({
  target,
  takenNames,
  onClose,
  returnFocusTo
}: {
  target: ProfileNameDialogTarget | null
  /** Names of the other profiles, compared without case. */
  takenNames: readonly string[]
  onClose: () => void
  returnFocusTo?: () => HTMLElement | null
}): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const errorId = useId()
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [switchNow, setSwitchNow] = useState(false)
  const failure = useAppStore((s) =>
    (target?.kind === 'create' && s.orcaProfileFailureOperation === 'create') ||
    (target?.kind === 'rename' &&
      s.orcaProfileFailureOperation === 'rename' &&
      s.orcaProfileRetryTargetId === target.profile.id)
      ? s.orcaProfileFailure
      : null
  )
  // Seed on every open so a cancelled draft cannot reappear; the last target stays while the dialog closes.
  const [shown, setShown] = useState(target)
  if (target && target !== shown) {
    setShown(target)
    setValue(target.kind === 'create' ? target.suggestedName : target.profile.name)
    setSwitchNow(false)
  }

  const name = normalizeOrcaProfileName(value)
  const taken =
    name !== null && takenNames.some((other) => other.toLowerCase() === name.toLowerCase())
  const canSubmit = name !== null && !taken && !busy

  const submit = async (): Promise<void> => {
    if (!target || name === null || !canSubmit) {
      return
    }
    if (target.kind === 'rename' && name === target.profile.name) {
      onClose()
      return
    }
    setBusy(true)
    const store = useAppStore.getState()
    if (target.kind === 'create') {
      const created = await store.createLocalOrcaProfile(name)
      setBusy(false)
      if (created) {
        onClose()
        if (switchNow) {
          void store.switchOrcaProfile(created.id)
        }
      }
    } else {
      const renamed = await store.renameOrcaProfile(target.profile.id, name)
      setBusy(false)
      if (renamed) {
        onClose()
      }
    }
  }

  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        size="form"
        busy={busy}
        onCloseAutoFocus={(event) => {
          const opener = returnFocusTo?.()
          if (opener?.isConnected) {
            event.preventDefault()
            opener.focus()
          }
        }}
        // Only a new profile has a line to describe it.
        {...(shown?.kind === 'create' ? {} : { 'aria-describedby': undefined })}
      >
        <DialogHeader>
          <DialogTitle>
            {shown?.kind === 'rename'
              ? t('orcaProfiles.manage.renameTitle', 'Rename profile')
              : t('orcaProfiles.switcher.new', 'New profile')}
          </DialogTitle>
          {shown?.kind === 'create' ? (
            <DialogDescription>
              {t(
                'orcaProfiles.manage.createDescription',
                'It starts empty, with its own projects and settings.'
              )}
            </DialogDescription>
          ) : null}
        </DialogHeader>
        {shown?.kind === 'create' && <ProfileScope />}
        <div className="grid gap-1.5">
          <Label htmlFor={inputId} variant="dialog-field">
            {t('orcaProfiles.manage.nameLabel', 'Name')}
          </Label>
          <Input
            id={inputId}
            autoFocus
            value={value}
            maxLength={ORCA_PROFILE_NAME_MAX_LENGTH}
            disabled={busy}
            aria-invalid={taken}
            aria-describedby={taken ? errorId : undefined}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              // An IME's Enter commits a candidate; it must not save a half-typed name.
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void submit()
              }
            }}
          />
          {taken ? (
            <DialogError id={errorId}>
              {t('orcaProfiles.manage.nameTaken', 'Another profile already has this name.')}
            </DialogError>
          ) : null}
          {failure && <DialogError>{profileFailureText(failure, t)}</DialogError>}
        </div>
        {shown?.kind === 'create' && (
          <Label variant="control" className="flex items-center">
            <Checkbox
              className="mr-2"
              checked={switchNow}
              disabled={busy}
              onCheckedChange={(checked) => setSwitchNow(checked === true)}
            />
            {t('profileUx.switchNow', 'Switch to it now')}
          </Label>
        )}
        <DialogFooter>
          <DialogCancel />
          <Button type="button" size="sm" disabled={!canSubmit} onClick={() => void submit()}>
            {shown?.kind === 'rename'
              ? t('orcaProfiles.manage.save', 'Save')
              : t('orcaProfiles.manage.create', 'Create profile')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
