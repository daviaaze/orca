import type { Translate } from '@/i18n/use-translate'
import type { OrcaProfileRefusal } from '../../../../shared/orca-profiles/profile-action-result'

const reasons: Record<string, [string, string]> = {
  stale_profile_browser_blocker: [
    'staleBlocker',
    'This tab or profile changed. Try switching again.'
  ],
  orca_profiles_unavailable_in_browser: [
    'desktopOnly',
    'Profile management is available in the Orca desktop app.'
  ],
  orca_profile_switch_canceled: ['canceled', 'Profile switch canceled.'],
  orca_profile_persistence_timeout: [
    'timeout',
    'The switch took too long. Your current profile was kept. Try again.'
  ],
  orca_profile_switch_quitting: ['quitting', 'Orca is closing. Open it again to switch profiles.'],
  orca_profile_store_operation_in_progress: [
    'busy',
    'Another profile operation is still running. Try again when it finishes.'
  ],
  orca_profile_changed_during_cutover: [
    'changed',
    'The session changed while switching. Try again.'
  ],
  orca_profile_window_checkpoint_failed: [
    'saveFailed',
    'Orca could not save the current session. Try again.'
  ],
  orca_browser_profile_switch_protected_state: [
    'browserProtected',
    'Some browser tabs have live state that cannot be restored. Review or close them before switching.'
  ],
  orca_browser_profile_switch_pending: [
    'browserPaused',
    'The in-app browser is paused after a failed profile switch. Restart Orca to use it again.'
  ],
  orca_browser_profile_rollback_failed_restart_required: [
    'browserPaused',
    'The in-app browser is paused after a failed profile switch. Restart Orca to use it again.'
  ],
  orca_profile_owner_unconfirmed_restart_required: [
    'restartRequired',
    'Orca could not confirm the active profile. Restart Orca before continuing.'
  ],
  orca_profile_rollback_failed: [
    'restartRequired',
    'Orca could not confirm the active profile. Restart Orca before continuing.'
  ],
  orca_profile_delete_blocked_default: ['defaultDelete', 'The default profile cannot be deleted.'],
  orca_profile_delete_blocked_active: [
    'activeDelete',
    'Switch to another profile before deleting this one.'
  ],
  orca_profile_delete_blocked_signed_in: [
    'signedInDelete',
    'Sign out of this profile before deleting it.'
  ],
  'orca_profile_delete_blocked_signed-in': [
    'signedInDelete',
    'Sign out of this profile before deleting it.'
  ],
  'orca_profile_delete_blocked_restart-required': [
    'restartDelete',
    'Restart Orca before deleting a profile that has been open in this run.'
  ],
  invalid_orca_profile_name: ['invalidName', 'Enter a profile name.'],
  duplicate_orca_profile_name: ['duplicateName', 'Another profile already has this name.'],
  unknown_orca_profile: ['missing', 'This profile no longer exists. Refresh the profile list.'],
  unknown_target_orca_profile: [
    'missing',
    'This profile no longer exists. Refresh the profile list.'
  ],
  unknown_source_orca_profile: [
    'missing',
    'This profile no longer exists. Refresh the profile list.'
  ],
  local_profile_disabled_by_managed_policy: [
    'managed',
    'Your organization requires a signed-in profile.'
  ],
  active_target_orca_profile_transfer_requires_relaunch: [
    'activeTransfer',
    'Switch away from the destination profile before moving this project.'
  ]
}

export function profileFailureText(failure: OrcaProfileRefusal, t: Translate): string {
  if (failure.code === 'orca_browser_profile_switch_pending' && !failure.browserPaused) {
    return t(
      'profileUx.busy',
      'Another profile operation is still running. Try again when it finishes.'
    )
  }
  if (failure.code === 'profile_move_incomplete') {
    return t('profileUx.moveIncomplete', 'Could not finish moving {{name}}. Try again.', {
      name: failure.projectName ?? t('profileUx.project', 'the project')
    })
  }
  const reason = reasons[failure.code]
  return reason
    ? t(`profileUx.${reason[0]}`, reason[1])
    : t('profileUx.unknown', 'Orca could not complete this profile action. Try again.')
}
