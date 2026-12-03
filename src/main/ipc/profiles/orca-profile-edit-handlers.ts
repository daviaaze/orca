import { ipcMain } from 'electron'
import type { OrcaProfileListState } from '../../../shared/orca-profiles/orca-profiles'
import type {
  DeleteOrcaProfileArgs,
  RenameOrcaProfileArgs
} from '../../../shared/orca-profiles/orca-profile-edits'
import { deleteOrcaProfile } from '../../orca-profiles/profile-deletion'
import { renameOrcaProfile } from '../../orca-profiles/profile-rename'
import { orcaProfilesOpenedThisRun } from '../../orca-profiles/profiles-opened-this-run'
import { runExclusiveProfileStoreOperation } from '../../startup/profile-startup/profile-store-exclusion'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { profileIdFromArgs } from './orca-profile-id-arg'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { syncProfileDesktopEntries } from '../../window/desktop-integration/profile-desktop-entries'

export function registerOrcaProfileEditHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('orcaProfiles:rename', (_event, args: RenameOrcaProfileArgs): OrcaProfileListState => {
    const userDataPath = getProfileUserDataPath()
    const result = renameOrcaProfile(
      { profileId: profileIdFromArgs(args), name: args.name },
      userDataPath
    )
    void syncProfileDesktopEntries(userDataPath)
    return result
  })

  ipc.handle(
    'orcaProfiles:delete',
    (_event, args: DeleteOrcaProfileArgs): Promise<OrcaProfileListState> => {
      const profileId = profileIdFromArgs(args)
      // A switch in flight could make this profile the active one before its files are gone.
      const userDataPath = getProfileUserDataPath()
      return runExclusiveProfileStoreOperation(async () => {
        const result = await deleteOrcaProfile(profileId, {
          userDataPath,
          openedThisRunProfileIds: orcaProfilesOpenedThisRun()
        })
        void syncProfileDesktopEntries(userDataPath)
        return result
      })
    }
  )
}
