import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  getOrcaProfileBrowserPartitionSegment,
  type OrcaProfileSummary
} from '../../../shared/orca-profiles/orca-profiles'
import { BrowserRoutePartitionBindingStore } from '../../browser/routing/partitions/browser-route-partition-binding-store'
import { browserRoutePartitionBindingFilePath } from '../../browser/routing/partitions/browser-route-partition-binding-runtime'
import { getOrcaProfileDirectory } from '../profile-storage-paths'
import { isProfileDeletionPartitionName } from './profile-deletion-intent'
import { profileDeletionDirectoryIdentity, profileDeletionPathInfo } from './profile-deletion-paths'

export async function listOrcaProfileBrowserStorageDirectories(
  profileId: string,
  profileDirectory: string,
  userDataPath: string
): Promise<string[]> {
  const partitionDataRoot = join(userDataPath, 'Partitions')
  profileDeletionDirectoryIdentity(userDataPath, partitionDataRoot)
  const sessionPrefix = `orca-profile-${getOrcaProfileBrowserPartitionSegment(profileId)}-browser-`
  let names: string[]
  try {
    names = await readdir(partitionDataRoot)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
    names = []
  }
  const directories = names
    .filter((name) => name.startsWith(sessionPrefix))
    .map((name) => {
      if (!isProfileDeletionPartitionName(profileId, name)) {
        throw new Error('orca_profile_delete_invalid_partition')
      }
      return join(partitionDataRoot, name)
    })
  for (const partition of profileRoutePartitions(profileDirectory, userDataPath)) {
    directories.push(join(partitionDataRoot, partition.slice('persist:'.length)))
  }
  return [...new Set(directories)]
}

export function assertProfileBrowserPartitionsUnclaimed(
  userDataPath: string,
  profileId: string,
  names: readonly string[],
  profiles: readonly OrcaProfileSummary[]
): void {
  const routes = new Set(names.filter((name) => name.startsWith('orca-browser-v1-')))
  if (routes.size === 0) {
    return
  }
  for (const profile of profiles) {
    if (profile.id === profileId) {
      continue
    }
    for (const partition of profileRoutePartitions(
      getOrcaProfileDirectory(profile.id, userDataPath),
      userDataPath
    )) {
      if (routes.has(partition.slice('persist:'.length))) {
        throw new Error('orca_profile_delete_shared_browser_partition')
      }
    }
  }
}

function profileRoutePartitions(profileDirectory: string, userDataPath: string): readonly string[] {
  const filePath = browserRoutePartitionBindingFilePath(profileDirectory)
  const info = profileDeletionPathInfo(userDataPath, filePath)
  if (!info) {
    return []
  }
  if (!info.isFile()) {
    throw new Error('orca_profile_delete_invalid_browser_bindings')
  }
  return [...new BrowserRoutePartitionBindingStore({ filePath }).listBindings().keys()]
}
