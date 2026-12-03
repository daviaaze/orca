import { expect, it } from 'vitest'
import { KnownRuntimeEnvironmentSchema } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { BrowserClientHostLeaseAuthority } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { PairedRuntimeBrowserClientHostRegistry } from './paired-runtime-browser-client-host-registry'
import {
  restorePairedBrowserClientHosts,
  type BrowserHostStartOptions
} from './paired-runtime-browser-client-host-restoration'

const authority: BrowserClientHostLeaseAuthority = {
  authorityRuntimeId: 'runtime-A',
  authorityEpoch: 'epoch-A',
  browserHostClientId: 'client-A',
  browserHostGeneration: 1,
  pageCommandProtocolVersion: 1
}

it.each([true, false])(
  'continues restoring other A hosts after a failure, reopening only with retirement proof=%s',
  async (confirmed) => {
    const starts = ['unavailable', 'usable'].map((id) => ({
      environmentId: id,
      orcaProfileId: 'restore-A',
      authorityRuntimeId: 'runtime-A',
      environment: KnownRuntimeEnvironmentSchema.parse({
        id,
        name: id,
        createdAt: 1,
        updatedAt: 1,
        pairingRevision: 1,
        lastUsedAt: null,
        runtimeId: null,
        preferredEndpointId: `fixture-${id}`,
        endpoints: [
          {
            id: `fixture-${id}`,
            kind: 'websocket',
            label: 'Synthetic fixture',
            endpoint: 'ws://127.0.0.1:1',
            deviceToken: 'synthetic-unused-device-token',
            publicKeyB64: Buffer.alloc(32).toString('base64')
          }
        ]
      })
    }))
    const registry = new PairedRuntimeBrowserClientHostRegistry({
      createComposition: (input) => ({
        start: async () => {
          if (input.environmentId === 'unavailable') {
            throw new Error('A host unavailable')
          }
          return authority
        },
        replaceAuthority: async () => authority,
        hostsPage: () => false,
        retirePage: async () => true,
        close: async () => input.environmentId !== 'unavailable' || confirmed,
        whenClosed: async () => {
          if (input.environmentId === 'unavailable' && !confirmed) {
            throw new Error('native teardown unconfirmed')
          }
        }
      })
    })
    const restore = restorePairedBrowserClientHosts(starts, {
      profileId: () => 'restore-A',
      start: (input: BrowserHostStartOptions) =>
        registry.start({
          environmentId: input.environment.id,
          pairingRevision: 1,
          authorityRuntimeId: input.authorityRuntimeId
        }),
      isRetired: (id) => registry.isEnvironmentRetired(id)
    })
    await (confirmed
      ? restore
      : expect(restore).rejects.toThrow('Browser client host rollback cleanup unconfirmed'))
    expect(registry.ownsAuthority('usable', authority)).toBe(true)
    expect(registry.isEnvironmentRetired('unavailable')).toBe(confirmed)
    await registry.closeEnvironment('usable')
  }
)
