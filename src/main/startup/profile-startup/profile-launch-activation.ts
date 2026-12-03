import { readRequestedOrcaProfileId } from './profile-launch-request'

/** Keep a launch's links/documents behind its switch, including requests received during startup. */
export function createProfileLaunchActivation(options: {
  whenReady: () => Promise<boolean>
  switchProfile: (profileId: string) => Promise<void>
  activate: (argv: readonly string[]) => void
  onFailure: (error: unknown) => void
}): (argv: readonly string[]) => void {
  let pending: Promise<void> | undefined
  return (argv) => {
    let requestedProfileId: string | undefined
    try {
      requestedProfileId = readRequestedOrcaProfileId(argv)
    } catch (error) {
      options.onFailure(error)
      return
    }
    if (requestedProfileId === undefined && pending === undefined) {
      options.activate(argv)
      return
    }
    const operation = (pending ?? Promise.resolve())
      .then(async () => {
        if (!(await options.whenReady())) {
          throw new Error('Cannot open --orca-profile: Orca startup did not complete')
        }
        if (requestedProfileId !== undefined) {
          await options.switchProfile(requestedProfileId)
        }
        options.activate(argv)
      })
      .catch(options.onFailure)
    pending = operation
    void operation.then(() => {
      if (pending === operation) {
        pending = undefined
      }
    })
  }
}
