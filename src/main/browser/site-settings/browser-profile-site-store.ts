import { app } from 'electron'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { durableWriteTempPath, writeFileDurableSync } from '../../filesystem/durable-file-write'

type CapturedBrowserProfileSiteStore<Entry> = Pick<
  BrowserProfileSiteStore<Entry>,
  'get' | 'set' | 'list' | 'forget'
>

export type BrowserProfileSiteStore<Entry> = {
  configure: (profileDirectory: string) => void
  capture: (profileDirectory?: string) => CapturedBrowserProfileSiteStore<Entry>
  get: (profileId: string, site: string) => Entry | undefined
  /** Null forgets the site. */
  set: (profileId: string, site: string, entry: Entry | null) => void
  list: (profileId: string) => [site: string, entry: Entry][]
  forget: (profileId: string) => void
}

type StoredSites<Entry> = Record<string, Record<string, Entry>>

export function createBrowserProfileSiteStore<Entry>({
  fileName,
  description,
  parseEntry
}: {
  fileName: string
  description: string
  parseEntry: (value: unknown) => Entry | null
}): BrowserProfileSiteStore<Entry> {
  let filePathOverride: string | null = null
  let cached: { path: string; sites: StoredSites<Entry> } | null = null

  // Resolve the fallback path lazily so profile configuration can override it.
  const storePath = (): string => filePathOverride ?? join(app.getPath('userData'), fileName)

  const parse = (raw: string): StoredSites<Entry> => {
    const parsed: unknown = JSON.parse(raw)
    const stored: StoredSites<Entry> = {}
    if (!parsed || typeof parsed !== 'object' || !('profiles' in parsed)) {
      return stored
    }
    const { profiles } = parsed
    if (!profiles || typeof profiles !== 'object') {
      return stored
    }
    for (const [profileId, sites] of Object.entries(profiles)) {
      if (!sites || typeof sites !== 'object') {
        continue
      }
      const parsedSites: Record<string, Entry> = {}
      for (const [site, value] of Object.entries(sites)) {
        const entry = parseEntry(value)
        if (entry !== null) {
          parsedSites[site] = entry
        }
      }
      stored[profileId] = parsedSites
    }
    return stored
  }

  const load = (path: string): StoredSites<Entry> => {
    if (cached?.path === path) {
      return cached.sites
    }
    let sites: StoredSites<Entry> = {}
    try {
      sites = parse(readFileSync(path, 'utf-8'))
    } catch {}
    cached = { path, sites }
    return sites
  }

  const persist = (sites: StoredSites<Entry>, path: string): void => {
    try {
      cached = { path, sites }
      mkdirSync(dirname(path), { recursive: true })
      writeFileDurableSync(
        durableWriteTempPath(path),
        path,
        `${JSON.stringify({ version: 1, profiles: sites }, null, 2)}\n`
      )
    } catch (error) {
      // Keep cached site preferences usable when a disk write fails.
      console.error(`[browser] Could not save ${description}:`, error)
    }
  }

  const scoped = (path: () => string): CapturedBrowserProfileSiteStore<Entry> => ({
    get: (profileId, site) => load(path())[profileId]?.[site],
    set: (profileId, site, entry) => {
      const filePath = path()
      const stored = load(filePath)
      const sites = { ...stored[profileId] }
      if (entry === null) {
        delete sites[site]
      } else {
        sites[site] = entry
      }
      persist({ ...stored, [profileId]: sites }, filePath)
    },
    list: (profileId) =>
      Object.entries(load(path())[profileId] ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    forget: (profileId) => {
      const filePath = path()
      const stored = load(filePath)
      if (!(profileId in stored)) {
        return
      }
      const { [profileId]: _forgotten, ...rest } = stored
      persist(rest, filePath)
    }
  })
  return {
    ...scoped(storePath),
    configure: (profileDirectory) => {
      filePathOverride = join(profileDirectory, fileName)
    },
    capture: (profileDirectory) => {
      const path = profileDirectory ? join(profileDirectory, fileName) : storePath()
      return scoped(() => path)
    }
  }
}
