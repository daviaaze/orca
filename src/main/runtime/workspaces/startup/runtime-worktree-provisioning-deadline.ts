import { trackProfileOperation } from '../../../persistence/loading-store/profile-operation-admission'

/** Creation may reply early, but terminal writes still belong to the outgoing profile's drain. */
export async function waitForWorktreeTerminalProvisioning(
  provisioning: Promise<unknown>
): Promise<void> {
  const { promise: deadline, resolve } = Promise.withResolvers<void>()
  const timer = setTimeout(resolve, 10_000)
  try {
    await Promise.race([trackProfileOperation(provisioning), deadline])
  } finally {
    clearTimeout(timer)
  }
}
