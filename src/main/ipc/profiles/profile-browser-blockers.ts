import { randomUUID } from 'node:crypto'
import { webContents, type WebContents } from 'electron'
import type { OrcaProfileBlockerPage } from '../../../shared/orca-profiles/profile-action-result'
import { protectedBrowserProfileGuests } from '../../browser/sessions/browser-profile-guests'
import { browserManager } from '../../browser/guest-lifecycle/manager/browser-manager'
import {
  browserProfileOperationsAllowed,
  browserProfileSessions
} from '../../browser/sessions/browser-profile-admission'
import { mainProcessState as state } from '../../startup/main-process-state'
import { getProfileUIWindows } from '../../startup/profile-startup/profile-ui-windows'
import { captureProfileStore } from '../../persistence/loading-store/store-swap'
import type { Store } from '../../persistence/loading-store/store'
import { runExclusiveProfileStoreOperation } from '../../startup/profile-startup/profile-store-exclusion'
import { readPublishedProfileIndex } from '../../orca-profiles/profile-index-store'
import {
  getOrcaProfileIndexPath,
  getProfileUserDataPath
} from '../../orca-profiles/profile-storage-paths'
import { assertManagedProfileSelection } from '../../orca-profiles/managed-policy/managed-policy-state'

type Refusal = {
  profileId: string
  store: Store
  targetProfileId: string
  pages: Map<string, { guestId: number; pageId: string; worktreeId: string | null }>
}
const refusals = new Map<WebContents, Refusal>()
const cleanupRegistered = new WeakSet<WebContents>()

export function profileBrowserBlockerPages(
  sender: WebContents,
  owner: { profileId: string | undefined; store: Store | null; targetProfileId: string }
): OrcaProfileBlockerPage[] {
  const profileId = state.activeOrcaProfile?.profile.id
  if (
    !profileId ||
    !state.store ||
    profileId !== owner.profileId ||
    captureProfileStore(state.store) !== owner.store ||
    !owner.targetProfileId ||
    !getProfileUIWindows().some((window) => window.webContents === sender)
  ) {
    return []
  }
  const pages: Refusal['pages'] = new Map()
  const result: OrcaProfileBlockerPage[] = []
  for (const guest of protectedBrowserProfileGuests(
    profileId,
    state.core.runtime?.getAgentBrowserBridge() ?? null
  ).slice(0, 32)) {
    const context = browserManager.getManagedBrowserGuestContext(guest.id)
    if (!context?.browserPageId) {
      continue
    }
    const id = randomUUID()
    pages.set(id, {
      guestId: guest.id,
      pageId: context.browserPageId,
      worktreeId: context.worktreeId
    })
    result.push({ id, title: guest.getTitle().slice(0, 160) })
  }
  refusals.set(sender, {
    profileId,
    store: captureProfileStore(state.store),
    targetProfileId: owner.targetProfileId,
    pages
  })
  if (!cleanupRegistered.has(sender)) {
    cleanupRegistered.add(sender)
    sender.on('did-start-navigation', () => refusals.delete(sender))
    sender.once('destroyed', () => {
      refusals.delete(sender)
      cleanupRegistered.delete(sender)
    })
  }
  return result
}

export function resolveProfileBrowserBlocker(
  sender: WebContents,
  args: unknown
): Promise<
  | { status: 'shown' | 'closed'; pageId: string; worktreeId: string | null }
  | { status: 'refused'; code: string }
> {
  return runExclusiveProfileStoreOperation(async () => {
    const refusal = refusals.get(sender)
    const id = args && typeof args === 'object' && 'id' in args ? args.id : null
    const action = args && typeof args === 'object' && 'action' in args ? args.action : null
    const targetId =
      args && typeof args === 'object' && 'targetProfileId' in args ? args.targetProfileId : null
    const index = await readPublishedProfileIndex(getOrcaProfileIndexPath(getProfileUserDataPath()))
    const target = index?.profiles.find((profile) => profile.id === targetId)
    const page = typeof id === 'string' ? refusal?.pages.get(id) : undefined
    const guest = page ? webContents.fromId(page.guestId) : undefined
    if (
      !refusal ||
      !page ||
      !guest ||
      guest.isDestroyed() ||
      !state.store ||
      !target ||
      targetId !== refusal.targetProfileId ||
      !getProfileUIWindows().some((window) => window.webContents === sender) ||
      refusal.profileId !== state.activeOrcaProfile?.profile.id ||
      captureProfileStore(state.store) !== refusal.store ||
      !browserProfileOperationsAllowed() ||
      !browserProfileSessions(refusal.profileId).includes(guest.session) ||
      browserManager.getManagedBrowserGuestContext(guest.id)?.browserPageId !== page.pageId ||
      (action !== 'show' && action !== 'close')
    ) {
      return { status: 'refused', code: 'stale_profile_browser_blocker' }
    }
    assertManagedProfileSelection(target)
    if (action === 'close') {
      const { promise, resolve, reject } = Promise.withResolvers<void>()
      const closed = (): void => resolve()
      const refused = (): void => reject(new Error('orca_browser_profile_switch_protected_state'))
      const timer = setTimeout(() => reject(new Error('orca_profile_persistence_timeout')), 10_000)
      guest.once('destroyed', closed)
      guest.once('will-prevent-unload', refused)
      try {
        // The explicit close still honors the page's native beforeunload decision.
        guest.close({ waitForBeforeUnload: true })
        await promise
      } finally {
        clearTimeout(timer)
        guest.removeListener('destroyed', closed)
        guest.removeListener('will-prevent-unload', refused)
      }
      if (typeof id === 'string') {
        refusal.pages.delete(id)
      }
    }
    return {
      status: action === 'show' ? 'shown' : 'closed',
      pageId: page.pageId,
      worktreeId: page.worktreeId
    }
  })
}
