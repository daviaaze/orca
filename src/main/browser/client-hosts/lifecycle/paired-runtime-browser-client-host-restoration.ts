import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { BrowserClientHostLeaseAuthority } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'

export type BrowserHostStartOptions = {
  environment: KnownRuntimeEnvironment
  authorityRuntimeId: string
}

type RestorableHostStart = BrowserHostStartOptions & {
  environmentId: string
  orcaProfileId: string
}

/** An unavailable retired host is recoverable; a live or unconfirmed old authority is not. */
export async function restorePairedBrowserClientHosts(
  starts: readonly RestorableHostStart[],
  lifecycle: {
    profileId: () => string | null
    start: (input: BrowserHostStartOptions) => Promise<BrowserClientHostLeaseAuthority>
    isRetired: (environmentId: string) => boolean
  }
): Promise<void> {
  if (starts.some((input) => input.orcaProfileId !== lifecycle.profileId())) {
    throw new Error('paired_runtime_browser_client_host_restore_owner_mismatch')
  }
  const results = await Promise.allSettled(starts.map((input) => lifecycle.start(input)))
  const unsafe: unknown[] = []
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      if (!lifecycle.isRetired(starts[index].environmentId)) {
        unsafe.push(result.reason)
      } else {
        console.warn(
          '[browser-client-host] Retired host unavailable during rollback:',
          result.reason
        )
      }
    }
  })
  if (unsafe.length) {
    throw new AggregateError(unsafe, 'Browser client host rollback cleanup unconfirmed')
  }
}
