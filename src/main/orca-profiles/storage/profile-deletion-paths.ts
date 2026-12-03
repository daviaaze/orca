import { lstatSync, type Stats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export type ProfileDeletionDirectoryIdentity = Pick<Stats, 'dev' | 'ino' | 'birthtimeMs'>

/** Check every store-local ancestor, not just the final entry: recursive rm must never traverse a link. */
export function profileDeletionPathInfo(userDataPath: string, path: string): Stats | null {
  const root = resolve(userDataPath)
  const local = relative(root, resolve(path))
  if (isAbsolute(local) || local === '..' || local.startsWith(`..${sep}`)) {
    throw new Error('orca_profile_delete_path_outside_store')
  }
  const segments = local ? local.split(sep) : []
  let current = root
  for (let index = 0; index <= segments.length; index++) {
    let info: Stats
    try {
      info = lstatSync(current)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      throw error
    }
    if (info.isSymbolicLink() || (index < segments.length && !info.isDirectory())) {
      throw new Error('orca_profile_delete_unsafe_path')
    }
    if (index === segments.length) {
      return info
    }
    current = join(current, segments[index])
  }
  return null
}

export function profileDeletionDirectoryIdentity(
  userDataPath: string,
  directory: string
): ProfileDeletionDirectoryIdentity | null {
  const info = profileDeletionPathInfo(userDataPath, directory)
  if (!info) {
    return null
  }
  if (!info.isDirectory()) {
    throw new Error('orca_profile_delete_unsafe_directory')
  }
  return { dev: info.dev, ino: info.ino, birthtimeMs: info.birthtimeMs }
}

export function assertProfileDeletionDirectoryIdentity(
  userDataPath: string,
  directory: string,
  expected: ProfileDeletionDirectoryIdentity | null
): boolean {
  const actual = profileDeletionDirectoryIdentity(userDataPath, directory)
  if (!actual) {
    return false
  }
  if (
    !expected ||
    actual.dev !== expected.dev ||
    actual.ino !== expected.ino ||
    actual.birthtimeMs !== expected.birthtimeMs
  ) {
    throw new Error('orca_profile_delete_directory_changed')
  }
  return true
}

export function assertProfileDeletionIndexPaths(userDataPath: string, indexPath: string): void {
  for (const path of [indexPath, `${indexPath}.bak`, `${indexPath}.tmp`]) {
    const info = profileDeletionPathInfo(userDataPath, path)
    if (info && !info.isFile()) {
      throw new Error('orca_profile_delete_unsafe_index')
    }
  }
}

export async function profileDeletionPathInfoAsync(
  userDataPath: string,
  path: string
): Promise<Stats | null> {
  const root = resolve(userDataPath)
  const local = relative(root, resolve(path))
  if (isAbsolute(local) || local === '..' || local.startsWith(`..${sep}`)) {
    throw new Error('orca_profile_delete_path_outside_store')
  }
  const segments = local ? local.split(sep) : []
  let current = root
  for (let index = 0; index <= segments.length; index++) {
    let info: Stats
    try {
      info = await lstat(current)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      throw error
    }
    if (info.isSymbolicLink() || (index < segments.length && !info.isDirectory())) {
      throw new Error('orca_profile_delete_unsafe_path')
    }
    if (index === segments.length) {
      return info
    }
    current = join(current, segments[index])
  }
  return null
}

export async function profileDeletionDirectoryIdentityAsync(
  userDataPath: string,
  directory: string
): Promise<ProfileDeletionDirectoryIdentity | null> {
  const info = await profileDeletionPathInfoAsync(userDataPath, directory)
  if (!info) {
    return null
  }
  if (!info.isDirectory()) {
    throw new Error('orca_profile_delete_unsafe_directory')
  }
  return { dev: info.dev, ino: info.ino, birthtimeMs: info.birthtimeMs }
}

export async function assertProfileDeletionIndexPathsAsync(
  userDataPath: string,
  indexPath: string
): Promise<void> {
  for (const path of [indexPath, `${indexPath}.bak`, `${indexPath}.tmp`]) {
    const info = await profileDeletionPathInfoAsync(userDataPath, path)
    if (info && !info.isFile()) {
      throw new Error('orca_profile_delete_unsafe_index')
    }
  }
}
