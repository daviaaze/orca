import { readRequestedOrcaProfileId } from './profile-launch-request'
import { showProfileLaunchFailure } from './profile-launch-dialogs'

/** Keep a launch's links/documents behind its switch, including requests received during startup. */
export function createProfileLaunchActivation(options: {
  whenReady: () => Promise<boolean>
  switchProfile: (profileId: string) => Promise<void>
  activate: (argv: readonly string[]) => void
  onFailure?: (error: unknown) => void | Promise<void>
}): (argv: readonly string[]) => void {
  let pending: Promise<void> | undefined
  return (argv) => {
    let requestedProfileId: string | undefined
    let parseFailure: unknown
    try {
      requestedProfileId = readRequestedOrcaProfileId(argv)
    } catch (error) {
      parseFailure = error
    }
    if (requestedProfileId === undefined && parseFailure === undefined && pending === undefined) {
      options.activate(argv)
      return
    }
    const operation = (pending ?? Promise.resolve())
      .then(async () => {
        if (!(await options.whenReady())) {
          throw new Error('Cannot open --orca-profile: Orca startup did not complete')
        }
        if (parseFailure !== undefined) {
          throw parseFailure
        }
        if (requestedProfileId !== undefined) {
          await options.switchProfile(requestedProfileId)
        }
        options.activate(argv)
      })
      .catch(async (error) => {
        await (options.onFailure ?? showProfileLaunchFailure)(error)
      })
    pending = operation
    void operation.then(() => {
      if (pending === operation) {
        pending = undefined
      }
    })
  }
}
