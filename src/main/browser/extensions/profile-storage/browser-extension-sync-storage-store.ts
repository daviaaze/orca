import {
  BrowserExtensionProfileDocumentStore,
  closeBrowserExtensionProfileDocumentStoreOnQuit
} from './browser-extension-profile-document-store'
import { getBrowserExtensionProfileDataDirectory } from './browser-extension-profile-data-directory'

const syncStorageStores = new Map<string, BrowserExtensionProfileDocumentStore>()

/**
 * chrome.storage.sync items per browser profile and extension, kept on this machine the way
 * Chrome keeps them for a user who is not signed in. One file per extension, so a write rewrites
 * only that extension's items (up to 100 KB).
 */
export function getBrowserExtensionSyncStorageStore(): BrowserExtensionProfileDocumentStore {
  const directory = getBrowserExtensionProfileDataDirectory()
  let store = syncStorageStores.get(directory)
  if (!store) {
    store = new BrowserExtensionProfileDocumentStore(directory)
    closeBrowserExtensionProfileDocumentStoreOnQuit(store)
    syncStorageStores.set(directory, store)
  }
  return store
}
