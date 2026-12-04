import { createHash } from 'node:crypto'

/**
 * Several data dirs can share one launcher directory (a work store and a personal store, a dev profile),
 * and every store names its first profile `local-default`. Entries are therefore keyed by the data dir
 * they belong to, so two stores neither overwrite each other's files nor prune them.
 */
export function storeEntryPrefix(userDataPath: string): string {
  return `orca-profile-${createHash('sha1').update(userDataPath).digest('hex').slice(0, 8)}-`
}

/**
 * A Desktop Entry string value (the spec's string/localestring type). A reader splits a file on newlines,
 * so an unescaped newline in a profile name would write new keys (`Hidden=true` hides the launcher).
 * Backslash, newline, CR and tab are escaped; leading and trailing spaces, which a reader strips, become `\s`.
 */
export function desktopEntryString(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/^ +/, (spaces) => '\\s'.repeat(spaces.length))
    .replace(/ +$/, (spaces) => '\\s'.repeat(spaces.length))
}

export function desktopEntryOwnership(userDataPath: string, profileId: string): string[] {
  return [
    'X-Orca-Managed=true',
    `X-Orca-User-Data-Path=${desktopEntryString(userDataPath)}`,
    `X-Orca-Profile-Id=${desktopEntryString(profileId)}`
  ]
}
