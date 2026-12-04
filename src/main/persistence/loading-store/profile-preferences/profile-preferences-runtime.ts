import type { StoreRuntimeState } from '../store-runtime-state'

export type ProfilePreferencesRuntime = Pick<
  StoreRuntimeState,
  | 'activeViewPreference'
  | 'dataFile'
  | 'githubCacheDirty'
  | 'githubCachePersistedAt'
  | 'githubCacheLegacyFileHash'
  | 'githubCachePersistenceDisabled'
  | 'githubCachePersistTimer'
  | 'githubCacheRetryDelayMs'
  | 'githubCacheRows'
  | 'githubCacheWriteListeners'
  | 'profileMaintenancePending'
  | 'profileQuitPhase'
  | 'quitFlushStarted'
  | 'writesFrozen'
  | 'protectedSecrets'
  | 'runDurableMutation'
  | 'settingsChangeListeners'
  | 'state'
  | 'uiChangeListeners'
>
