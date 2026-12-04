import { useAppStore } from '@/store'
import { useState } from 'react'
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
import { DialogCancel } from '@/components/ui/dialog-parts'
import { profileFailureText } from './profile-failure-text'
import { reconcileOrcaProfileBrowserFailure } from '@/store/slices/orca-profiles/orca-profile-failure-scope'

async function resolveProfileBrowserPage(
  id: string,
  close: boolean,
  target: string | null,
  requestId: string | null
): Promise<void> {
  const browserPauseRevision = useAppStore.getState().orcaProfileBrowserPauseRevision
  try {
    const result = await window.api.orcaProfiles.resolveBrowserBlocker(
      id,
      close ? 'close' : 'show',
      target ?? ''
    )
    const state = useAppStore.getState()
    if (state.orcaProfileFailureRequestId !== requestId || state.orcaProfileProgress) {
      return
    }
    if (result.status === 'refused') {
      useAppStore.setState((current) => {
        if (current.orcaProfileFailureRequestId !== requestId) {
          return current
        }
        const paused =
          current.orcaProfileBrowserPauseRevision === browserPauseRevision
            ? current.orcaProfileBrowserPaused || result.browserPaused === true
            : current.orcaProfileBrowserPaused
        return {
          orcaProfileBrowserPaused: paused,
          orcaProfileFailure: reconcileOrcaProfileBrowserFailure(result, paused)
        }
      })
      return
    }
    if (close) {
      state.closeBrowserPage(result.pageId)
      if (target) {
        await state.switchOrcaProfile(target)
      }
    } else {
      if (result.worktreeId) {
        state.setActiveWorktree(result.worktreeId)
        state.focusBrowserTabInWorktree(result.worktreeId, result.pageId, { surfacePane: true })
      }
      useAppStore.setState((current) =>
        current.orcaProfileFailureRequestId === requestId
          ? { orcaProfileFailure: null, orcaProfileFailureRequestId: null }
          : current
      )
    }
  } catch (error) {
    console.warn('[profiles] Browser blocker action failed:', error)
    useAppStore.setState((current) =>
      current.orcaProfileFailureRequestId === requestId
        ? { orcaProfileFailure: { status: 'refused', code: 'unknown_profile_error' } }
        : current
    )
  }
}

export function ProfileActionErrorDialog(): React.JSX.Element {
  const t = useTranslate()
  const failure = useAppStore((s) => s.orcaProfileFailure)
  const operation = useAppStore((s) => s.orcaProfileFailureOperation)
  const target = useAppStore((s) => s.orcaProfileRetryTargetId)
  const requestId = useAppStore((s) => s.orcaProfileFailureRequestId)
  const progress = useAppStore((s) => s.orcaProfileProgress)
  const browserPaused = useAppStore((s) => s.orcaProfileBrowserPaused)
  const [busy, setBusy] = useState(false)
  const open = Boolean(!progress && failure && (operation === 'switch' || operation === 'transfer'))
  const resolvePage = (id: string, close: boolean): void => {
    setBusy(true)
    void resolveProfileBrowserPage(id, close, target, requestId).finally(() => setBusy(false))
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value) =>
        !value &&
        useAppStore.setState((current) =>
          current.orcaProfileFailureRequestId === requestId &&
          current.orcaProfileFailure === failure
            ? { orcaProfileFailure: null, orcaProfileFailureRequestId: null }
            : current
        )
      }
    >
      <DialogContent size="form">
        <DialogHeader>
          <DialogTitle>
            {t('profileUx.actionFailed', 'Profile action could not be completed')}
          </DialogTitle>
          <DialogDescription>{failure && profileFailureText(failure, t)}</DialogDescription>
        </DialogHeader>
        {failure && (
          <details className="text-xs text-muted-foreground">
            <summary>{t('profileUx.details', 'Details')}</summary>
            <code>{failure.code}</code>
          </details>
        )}
        {failure?.pages?.map((page) => (
          <div key={page.id} className="space-y-2 rounded-md border p-3">
            <p className="truncate text-sm" title={page.title}>
              {page.title || t('profileUx.browserTab', 'Browser tab')}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !target}
                onClick={() => void resolvePage(page.id, false)}
              >
                {t('profileUx.showTab', 'Show tab')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || !target}
                onClick={() => void resolvePage(page.id, true)}
              >
                {t('profileUx.closeTabSwitch', 'Close tab and switch')}
              </Button>
            </div>
          </div>
        ))}
        <DialogFooter>
          <DialogCancel>{t('profileUx.close', 'Close')}</DialogCancel>
          {browserPaused ? (
            <Button size="sm" onClick={() => void window.api.app.restart()}>
              {t('profileUx.restart', 'Restart Orca')}
            </Button>
          ) : target && operation === 'switch' ? (
            <Button size="sm" onClick={() => void useAppStore.getState().switchOrcaProfile(target)}>
              {t('profileUx.retry', 'Try again')}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
