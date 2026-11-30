import {
  app,
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'
import { pathToFileURL } from 'node:url'
import { createProfileContext, type ProfileContext } from '../../orca-profiles/profile-context'
import type { Store } from '../../persistence/loading-store/store'
import type { ProfileContextOwner } from '../../../shared/orca-profiles/profile-context-owner'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { desktopRendererHtmlPath } from '../../window/desktop-bundle-paths'
import { ProfileRequestAdmission } from './profile-request-admission'

let admission: ProfileRequestAdmission | undefined
const documents = new Map<WebContents, string>()

export function initializeProfileRequests(profileId: string, store: Store): ProfileContext {
  if (admission) {
    throw new Error('profile_context_already_initialized')
  }
  admission = new ProfileRequestAdmission(createProfileContext(profileId, store))
  ipcMain.on('profiles:document-owner', (event) => {
    const document = documents.get(event.sender)
    if (!document || !isAppDocument(event, document)) {
      event.returnValue = null
      return
    }
    event.returnValue = profileRequests().enroll(event.sender.id)
  })
  return admission.context
}

function isAppDocument(event: IpcMainEvent | IpcMainInvokeEvent, url: string): boolean {
  const frame = event.senderFrame
  if (!frame || frame !== event.sender.mainFrame || !URL.canParse(frame.url)) {
    return false
  }
  const actual = new URL(frame.url)
  const expected = new URL(url)
  return (
    actual.origin === expected.origin &&
    actual.protocol === expected.protocol &&
    actual.host === expected.host &&
    actual.pathname === expected.pathname
  )
}

export function registerProfileDocument(
  contents: WebContents,
  entry: 'index.html' | 'popout.html' | 'space.html'
): void {
  const url =
    !app.isPackaged && process.env.ELECTRON_RENDERER_URL
      ? new URL(entry === 'index.html' ? '/' : entry, process.env.ELECTRON_RENDERER_URL).href
      : pathToFileURL(desktopRendererHtmlPath(entry)).href
  documents.set(contents, url)
  contents.once('destroyed', () => {
    profileRequests().retire(contents.id)
    documents.delete(contents)
  })
}

export function profileRequests(): ProfileRequestAdmission {
  if (!admission) {
    throw new Error('profile_context_unavailable')
  }
  return admission
}

export function captureProfileDocument(
  event: IpcMainEvent | IpcMainInvokeEvent,
  owner: ProfileContextOwner
): ProfileContext {
  const document = documents.get(event.sender)
  if (!document || !isAppDocument(event, document)) {
    throw new Error('untrusted_profile_document')
  }
  return profileRequests().capture(event.sender.id, owner)
}

export function profileRequestRegistrar(store: Store): IpcHandleRegistrar {
  const requests = profileRequests()
  if (requests.context.store !== store) {
    throw new Error('profile_store_owner_mismatch')
  }
  return {
    handle(channel, listener) {
      ipcMain.handle(channel, (event, owner: ProfileContextOwner, ...args) => {
        captureProfileDocument(event, owner)
        return requests.run(event.sender.id, owner, () => listener(event, ...args))
      })
    }
  }
}
