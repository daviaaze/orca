import { useTranslate } from '@/i18n/use-translate'

export function ProfileScope(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-2 text-xs leading-5 text-muted-foreground">
      <p>
        <strong className="font-medium text-foreground">
          {t('profileUx.separateTitle', 'What a profile separates')}
        </strong>
        <br />
        {t('profileUx.separate', 'Projects, worktrees, settings, layout and the in-app browser.')}
      </p>
      <p>
        <strong className="font-medium text-foreground">
          {t('profileUx.sharedTitle', 'What is shared in this Orca')}
        </strong>
        <br />
        {t(
          'profileUx.shared',
          'Paired devices, remote servers, bots and chats, the AI vault and background terminals. These services and their credentials are not isolated by profiles.'
        )}
      </p>
      <p>
        {t(
          'profileUx.isolation',
          'For independent stores, use a separate Orca launcher or data store.'
        )}
      </p>
    </div>
  )
}
