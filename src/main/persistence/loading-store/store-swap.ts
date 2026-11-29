import type { Store } from './store'
import { isDeepStrictEqual } from 'node:util'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import { invalidateProfileWorktreeCatalogs } from '../../workspaces/catalog/local-worktree-scan-generation'

type Subscription = {
  bind: (store: Store) => () => void
  unsubscribe: () => void
  invalidate?: (cutover: {
    updates: Partial<GlobalSettings>
    settings: GlobalSettings
    ui: PersistedUIState
    uiChanged: boolean
  }) => void
}

let swap: ((next: Store) => void) | undefined
const innerStores = new WeakMap<object, () => Store>()

/** Capture one profile for asynchronous retirement; the proxy itself deliberately follows cutover. */
export function captureProfileStore<T extends object>(store: T): T | Store {
  return innerStores.get(store)?.() ?? store
}

/** Retained methods and subscriptions always follow the currently published store. */
export function makeSwappableStore(initial: Store): Store {
  let current = initial
  const subscriptions = new Set<Subscription>()
  const subscribe = (
    bind: Subscription['bind'],
    invalidate?: Subscription['invalidate']
  ): (() => void) => {
    const subscription = { bind, unsubscribe: bind(current), invalidate }
    subscriptions.add(subscription)
    return () => {
      subscriptions.delete(subscription)
      subscription.unsubscribe()
    }
  }
  swap = (next) => {
    const previousSettings = current.getSettings()
    const previousUI = current.getUI()
    current = next
    invalidateProfileWorktreeCatalogs()
    const settings = next.getSettings()
    const ui = next.getUI()
    // Both objects are typed settings snapshots; keys from their union cover removed optional values too.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keys come only from GlobalSettings snapshots.
    const keys = Object.keys({ ...previousSettings, ...settings }) as (keyof GlobalSettings)[]
    const updates: Partial<GlobalSettings> = Object.fromEntries(
      keys
        .filter((key) => !isDeepStrictEqual(previousSettings[key], settings[key]))
        .map((key) => [key, settings[key]])
    )
    const cutover = { updates, settings, ui, uiChanged: !isDeepStrictEqual(previousUI, ui) }
    for (const subscription of subscriptions) {
      try {
        subscription.unsubscribe()
        subscription.unsubscribe = subscription.bind(current)
      } catch (error) {
        console.error('[store-swap] Could not rebind a store observer:', error)
      }
    }
    // State caches cannot wait for an unrelated first write in the new profile.
    for (const subscription of subscriptions) {
      try {
        subscription.invalidate?.(cutover)
      } catch (error) {
        console.error('[store-swap] State observer failed to rebuild:', error)
      }
    }
  }
  const methods = new Map<string | symbol, (...args: never[]) => unknown>()
  const readProperty = (prop: string | symbol) => {
    if (prop === 'onSettingsChanged') {
      return (listener: Parameters<Store['onSettingsChanged']>[0]) =>
        subscribe(
          (store) => store.onSettingsChanged(listener),
          ({ updates, settings }) => {
            if (Object.keys(updates).length > 0) {
              listener(updates, settings)
            }
          }
        )
    }
    if (prop === 'onUIChanged') {
      return (listener: Parameters<Store['onUIChanged']>[0]) =>
        subscribe(
          (store) => store.onUIChanged(listener),
          ({ ui, uiChanged }) => {
            if (uiChanged) {
              listener(ui)
            }
          }
        )
    }
    if (prop === 'onStateWritten') {
      return (listener: Parameters<Store['onStateWritten']>[0]) =>
        subscribe(
          (store) => store.onStateWritten(listener),
          () => listener(undefined)
        )
    }
    if (prop === 'onWorkspaceSessionWritten') {
      return (listener: Parameters<Store['onWorkspaceSessionWritten']>[0]) =>
        subscribe((store) => store.onWorkspaceSessionWritten(listener))
    }
    if (prop === 'onWorkspaceSessionOperationEnded') {
      return (listener: Parameters<Store['onWorkspaceSessionOperationEnded']>[0]) =>
        subscribe((store) => store.onWorkspaceSessionOperationEnded(listener))
    }
    if (prop === 'onWorktreeMetaWritten') {
      return (listener: Parameters<Store['onWorktreeMetaWritten']>[0]) =>
        subscribe((store) => store.onWorktreeMetaWritten(listener))
    }
    if (prop === 'onGitHubCacheWritten') {
      return (listener: Parameters<Store['onGitHubCacheWritten']>[0]) =>
        subscribe((store) => store.onGitHubCacheWritten(listener), listener)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dynamic member reads delegate to the current real Store.
    const key = prop as keyof Store
    const value = current[key]
    if (typeof value === 'function') {
      return (...args: unknown[]) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: typed Store callers supply this method's arguments; lookup and invocation use the same current instance.
        const method = current[key] as (...args: unknown[]) => unknown
        return method.apply(current, args)
      }
    }
    return value
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: get and has forward every member to the current real Store; the empty target must not retain a retired profile.
  const proxy = new Proxy({} as Store, {
    get(_target, prop) {
      const cached = methods.get(prop)
      if (cached) {
        return cached
      }
      const value = readProperty(prop)
      if (typeof value === 'function') {
        methods.set(prop, value)
      }
      return value
    },
    has(_target, prop) {
      return prop in current
    }
  })
  innerStores.set(proxy, () => current)
  return proxy
}

export function swapStore(next: Store): void {
  if (!swap) {
    throw new Error('[store-swap] makeSwappableStore not yet called')
  }
  swap(next)
}
