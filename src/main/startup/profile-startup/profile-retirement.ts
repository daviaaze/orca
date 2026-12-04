import type { Store } from '../../persistence/loading-store/store'
import { withinProfilePersistenceDeadline } from '../../orca-profiles/storage/profile-persistence-deadline'
import { trackRetiringProfileStore } from '../../orca-profiles/project-transfer/profile-project-move-intent'

export function retireOutgoingProfileStore(
  profileId: string,
  store: Store,
  report: (error: unknown) => void
): void {
  void trackRetiringProfileStore(
    profileId,
    withinProfilePersistenceDeadline(() => store.freezeWritesAsync()).catch(
      async (error: unknown) => {
        report(error)
        await withinProfilePersistenceDeadline(() => store.abortProfileWritesAsync())
      }
    )
  ).catch(report)
}
