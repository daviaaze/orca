import * as fs from 'node:fs'
import fileOps from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { removeManagedDesktopEntry, writeManagedDesktopEntry } from './managed-desktop-entry'

const ownership = ['X-Orca-Managed=true', 'X-Orca-User-Data-Path=/store', 'X-Orca-Profile-Id=a']
const managed = `[Desktop Entry]\nName=Orca A\n${ownership.join('\n')}\n`
const foreign = '[Desktop Entry]\nName=User launcher\nExec=/user/command\n'
let directory = ''
let path = ''

beforeEach(() => {
  directory = fs.mkdtempSync(join(tmpdir(), 'orca-managed-entry-'))
  path = join(directory, 'profile.desktop')
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(directory, { recursive: true, force: true })
})

it('does not overwrite an entry created by a user during exclusive publication', async () => {
  const link = fileOps.link
  let intercepted = false
  vi.spyOn(fileOps, 'link').mockImplementation(async (source, destination) => {
    if (destination === path && !intercepted) {
      intercepted = true
      fs.writeFileSync(path, foreign)
    }
    await link(source, destination)
  })

  await writeManagedDesktopEntry(path, managed, ownership)

  expect(fs.readFileSync(path, 'utf8')).toBe(foreign)
  expect(fs.readdirSync(directory)).toEqual(['profile.desktop'])
})

it('restores an unowned inode that replaces the managed entry before rename', async () => {
  fs.writeFileSync(path, managed)
  const rename = fileOps.rename
  vi.spyOn(fileOps, 'rename').mockImplementation(async (source, destination) => {
    if (source === path) {
      fs.writeFileSync(path, foreign)
    }
    await rename(source, destination)
  })

  await writeManagedDesktopEntry(path, managed.replace('Orca A', 'Renamed'), ownership)

  expect(fs.readFileSync(path, 'utf8')).toBe(foreign)
  expect(fs.readdirSync(directory)).toEqual(['profile.desktop'])
})

it('does not prune or follow a symlink that replaces a stale managed entry', async () => {
  fs.writeFileSync(path, managed)
  const target = join(directory, 'user.desktop')
  fs.writeFileSync(target, foreign)
  const rename = fileOps.rename
  vi.spyOn(fileOps, 'rename').mockImplementation(async (source, destination) => {
    if (source === path) {
      fs.unlinkSync(path)
      fs.symlinkSync(target, path)
    }
    await rename(source, destination)
  })

  await removeManagedDesktopEntry(path, ownership)

  expect(fs.lstatSync(path).isSymbolicLink()).toBe(true)
  expect(fs.readFileSync(target, 'utf8')).toBe(foreign)
  expect(fs.readdirSync(directory).sort()).toEqual(['profile.desktop', 'user.desktop'])
})
