import { app } from 'electron'
import { mainProcessState as state } from '../main-process-state'

export class ProfileLaunchCancelledError extends Error {
  constructor() {
    super('Cannot open --orca-profile: profile not found')
    this.name = 'ProfileLaunchCancelledError'
  }
}

export function exitCancelledLaunch(): void {
  state.profileStateAdmission?.release()
  state.profileStateAdmission = undefined
  app.exit(1)
}
