import { ipcMain } from 'electron'
import type { OrcaProfileListState } from '../../../shared/orca-profiles/orca-profiles'
import type {
  DeleteOrcaProfileArgs,
  RenameOrcaProfileArgs
} from '../../../shared/orca-profiles/orca-profile-edits'
import { deleteOrcaProfile } from '../../orca-profiles/profile-deletion'
import { renameOrcaProfile } from '../../orca-profiles/profile-rename'
import { orcaProfilesOpenedThisRun } from '../../orca-profiles/profiles-opened-this-run'
import { listOrcaProfileBrowserStorageDirectories } from '../../orca-profiles/storage/profile-browser-storage-directories'
import { runExclusiveProfileStoreOperation } from '../../startup/profile-startup/profile-store-exclusion'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { profileIdFromArgs } from './orca-profile-id-arg'

export function registerOrcaProfileEditHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('orcaProfiles:rename', (_event, args: RenameOrcaProfileArgs): OrcaProfileListState =>
    renameOrcaProfile({ profileId: profileIdFromArgs(args), name: args.name })
  )

  ipc.handle(
    'orcaProfiles:delete',
    (_event, args: DeleteOrcaProfileArgs): Promise<OrcaProfileListState> => {
      const profileId = profileIdFromArgs(args)
      // A switch in flight could make this profile the active one before its files are gone.
      return runExclusiveProfileStoreOperation(() =>
        deleteOrcaProfile(profileId, {
          openedThisRunProfileIds: orcaProfilesOpenedThisRun(),
          listBrowserStorageDirectories: listOrcaProfileBrowserStorageDirectories
        })
      )
    }
  )
}
