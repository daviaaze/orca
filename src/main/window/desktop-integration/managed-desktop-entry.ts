import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const MAX_ENTRY_BYTES = 64 * 1024

export async function readManagedEntry(
  path: string,
  ownership: readonly string[]
): Promise<string | undefined> {
  let file: FileHandle | undefined
  try {
    file = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > MAX_ENTRY_BYTES) {
      return undefined
    }
    const contents = await file.readFile('utf8')
    const lines = contents.split('\n')
    return lines[0] === '[Desktop Entry]' && ownership.every((marker) => lines.includes(marker))
      ? contents
      : undefined
  } catch {
    return undefined
  } finally {
    if (file !== undefined) {
      await file.close()
    }
  }
}

async function publishIfVacant(source: string, destination: string): Promise<boolean> {
  try {
    await fs.link(source, destination)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      return false
    }
    throw error
  }
}

async function restoreDisplacedEntry(displaced: string, path: string): Promise<void> {
  if (await publishIfVacant(displaced, path)) {
    await fs.unlink(displaced)
  } else {
    console.warn(`[profile-desktop-entries] concurrent entry preserved at ${displaced}`)
  }
}

async function takeManagedEntry(
  path: string,
  ownership: readonly string[]
): Promise<string | undefined> {
  if ((await readManagedEntry(path, ownership)) === undefined) {
    return undefined
  }
  const displaced = join(dirname(path), `.orca-preserved-entry-${process.pid}-${randomUUID()}`)
  try {
    await fs.rename(path, displaced)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
  // Recheck the actual displaced inode: another writer may have won after the first read.
  if ((await readManagedEntry(displaced, ownership)) === undefined) {
    await restoreDisplacedEntry(displaced, path)
    return undefined
  }
  return displaced
}

export async function writeManagedDesktopEntry(
  path: string,
  contents: string,
  ownership: readonly string[]
): Promise<void> {
  if ((await readManagedEntry(path, ownership)) === contents) {
    return
  }
  const staged = join(dirname(path), `.orca-entry-${process.pid}-${randomUUID()}`)
  await fs.writeFile(staged, contents, { flag: 'wx', mode: 0o644 })
  try {
    if (await publishIfVacant(staged, path)) {
      return
    }
    const displaced = await takeManagedEntry(path, ownership)
    if (displaced === undefined) {
      return
    }
    let published = false
    try {
      published = await publishIfVacant(staged, path)
    } finally {
      await (published ? fs.unlink(displaced) : restoreDisplacedEntry(displaced, path))
    }
  } finally {
    await fs.unlink(staged)
  }
}

export async function removeManagedDesktopEntry(
  path: string,
  ownership: readonly string[]
): Promise<void> {
  const displaced = await takeManagedEntry(path, ownership)
  if (displaced !== undefined) {
    await fs.unlink(displaced)
  }
}
