import type { BrowserRoutePageAuthority } from '../guest-authority/browser-route-page-authority'
import type { PreparedBrowserRoutePartition } from './browser-route-session-state'
import type { BrowserRouteSessionRegistryDependencies } from './browser-route-session-registry-contract'

export function retireBrowserRouteSessionPage(
  live: ReadonlyMap<string, PreparedBrowserRoutePartition>,
  input: BrowserRoutePageAuthority,
  settle: (state: PreparedBrowserRoutePartition, page: BrowserRoutePageAuthority) => void
): boolean {
  const state = live.get(input.partition)
  if (!state || !state.pages.beginRetirement(input)) {
    return false
  }
  settle(state, input)
  return true
}

export function settleBrowserRouteSessionPageRetirement(
  live: Map<string, PreparedBrowserRoutePartition>,
  dependencies: Pick<
    BrowserRouteSessionRegistryDependencies,
    'retirePageAuthority' | 'clearPolicies'
  >,
  state: PreparedBrowserRoutePartition,
  page: BrowserRoutePageAuthority
): void {
  let retired = false
  try {
    retired = dependencies.retirePageAuthority({
      ...page,
      onRetired: () => {
        state.pages.completeRetirement(page)
        finalizeBrowserRouteSessionPartitionIfIdle(live, dependencies, state)
      }
    })
  } catch {
    // Keep route policy installed until exact guest destruction can be confirmed.
  }
  if (retired) {
    state.pages.completeRetirement(page)
  }
  finalizeBrowserRouteSessionPartitionIfIdle(live, dependencies, state)
}

export function finalizeBrowserRouteSessionPartitionIfIdle(
  live: Map<string, PreparedBrowserRoutePartition>,
  dependencies: Pick<BrowserRouteSessionRegistryDependencies, 'clearPolicies'>,
  state: PreparedBrowserRoutePartition
): void {
  if (!state.pages.isIdle() || live.get(state.partition) !== state) {
    return
  }
  live.delete(state.partition)
  try {
    dependencies.clearPolicies({ partition: state.partition, session: state.session })
  } catch {
    // Retired partitions remain outside admission when policy cleanup is unavailable.
  }
}
