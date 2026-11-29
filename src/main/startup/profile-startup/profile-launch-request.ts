const PROFILE_SWITCH = '--orca-profile'

export function readRequestedOrcaProfileId(argv: readonly string[]): string | undefined {
  let requested: string | undefined
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    if (argument === '--') {
      break
    }
    if (argument !== PROFILE_SWITCH && !argument.startsWith(`${PROFILE_SWITCH}=`)) {
      continue
    }
    if (requested !== undefined) {
      throw new Error('Only one --orca-profile may be requested')
    }
    const value =
      argument === PROFILE_SWITCH ? argv[++index] : argument.slice(PROFILE_SWITCH.length + 1)
    if (value === undefined || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)) {
      throw new Error('--orca-profile requires a valid profile ID')
    }
    requested = value
  }
  return requested
}
