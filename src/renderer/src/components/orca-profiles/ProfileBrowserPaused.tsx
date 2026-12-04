import { AlertTriangle } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'

export function ProfileBrowserPaused({
  panel = false
}: {
  panel?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const paused = useAppStore((s) => s.orcaProfileBrowserPaused)
  if (!paused) {
    return null
  }
  const message = t(
    'profileUx.browserPaused',
    'The in-app browser is paused after a failed profile switch. Restart Orca to use it again.'
  )
  const content = (
    <div
      role="alert"
      className={
        panel
          ? 'flex h-full flex-col items-center justify-center gap-3 p-6 text-center'
          : 'fixed inset-x-0 top-8 z-50 flex items-center justify-center gap-3 border-b border-status-warning-border bg-background px-4 py-2 text-sm'
      }
    >
      <AlertTriangle className="size-4 shrink-0 text-status-warning-foreground" aria-hidden />
      {panel && (
        <h3 className="text-base font-medium">
          {t('profileUx.browserEmpty', 'The browser is paused')}
        </h3>
      )}
      <p className="max-w-xl">{message}</p>
      <Button size="sm" variant="outline" onClick={() => void window.api.app.restart()}>
        {t('profileUx.restart', 'Restart Orca')}
      </Button>
    </div>
  )
  return panel ? content : createPortal(content, document.body)
}
