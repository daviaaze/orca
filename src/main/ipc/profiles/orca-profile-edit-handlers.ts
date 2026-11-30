import { ipcMain } from 'electron'
import type { OrcaProfileListState } from '../../../shared/orca-profiles/orca-profiles'
import type {
  DeleteOrcaProfileArgs,
  RenameOrcaProfileArgs
} from '../../../shared/orca-profiles/orca-profile-edits'
import { deleteOrcaProfile } from '../../orca-profiles/profile-deletion'
import { renameOrcaProfile } from '../../orca-profiles/profile-rename'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { orcaProfilesOpenedThisRun } from '../../orca-profiles/profiles-opened-this-run'
import { listOrcaProfileBrowserStorageDirectories } from '../../orca-profiles/storage/profile-browser-storage-directories'
import { runExclusiveOfProfileSwap } from '../../startup/profile-startup/swap-active-profile'
import { syncProfileDesktopEntries } from '../../window/desktop-integration/profile-desktop-entries'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { profileIdFromArgs } from './orca-profile-id-arg'

export function registerOrcaProfileEditHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('orcaProfiles:rename', (_event, args: RenameOrcaProfileArgs): OrcaProfileListState => {
    const state = renameOrcaProfile({ profileId: profileIdFromArgs(args), name: args.name })
    // The launcher carries the profile's name.
    syncProfileDesktopEntries(state.profiles, getProfileUserDataPath())
    return state
  })

  ipc.handle(
    'orcaProfiles:delete',
    (_event, args: DeleteOrcaProfileArgs): Promise<OrcaProfileListState> => {
      const profileId = profileIdFromArgs(args)
      // A switch in flight could make this profile the active one before its files are gone.
      return runExclusiveOfProfileSwap(async () => {
        const state = await deleteOrcaProfile(profileId, {
          openedThisRunProfileIds: orcaProfilesOpenedThisRun(),
          listBrowserStorageDirectories: listOrcaProfileBrowserStorageDirectories
        })
        syncProfileDesktopEntries(state.profiles, getProfileUserDataPath())
        return state
      })
    }
  )
}
