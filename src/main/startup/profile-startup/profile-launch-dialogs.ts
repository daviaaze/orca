import { app, BrowserWindow, dialog, type MessageBoxOptions } from 'electron'
import { prepareEarlyMainUiLanguage, translateMain } from '../../i18n/main-i18n'
import { focusExistingWindow } from '../main-window/main-window-actions'
import { mainProcessState as state } from '../main-process-state'

export async function promptForMissingProfile(): Promise<boolean> {
  await app.whenReady()
  await prepareEarlyMainUiLanguage()
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    title: translateMain('profileLauncher.notFoundTitle', 'Profile not found'),
    message: translateMain('profileLauncher.notFoundTitle', 'Profile not found'),
    detail: translateMain(
      'profileLauncher.notFoundDetail',
      'The requested profile does not exist in this Orca store. Open the default profile instead?'
    ),
    buttons: [
      translateMain('profileLauncher.openDefault', 'Open the default profile'),
      translateMain('profileLauncher.quit', 'Quit')
    ],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  })
  return response === 0
}

const REASONS: Record<string, { key: string; text: string }> = {
  missing: {
    key: 'missingReason',
    text: 'The requested profile does not exist in this Orca store. Choose an existing profile in Orca.'
  },
  invalid: {
    key: 'invalidReason',
    text: 'This launcher has an invalid profile ID. Choose a profile in Orca to recreate its launcher.'
  },
  busy: {
    key: 'busyReason',
    text: 'Orca is already changing profiles or preparing to restart. Wait for it to finish, then try again.'
  },
  quitting: {
    key: 'quittingReason',
    text: 'Orca is closing. Wait for it to close, then open this launcher again.'
  },
  startup: {
    key: 'startupReason',
    text: 'Orca could not finish starting. Close Orca and try opening this launcher again.'
  },
  browser: {
    key: 'browserReason',
    text: 'The built-in browser has tabs with unsaved or active work. Finish or close those tabs in Orca, then try again.'
  },
  save: {
    key: 'saveReason',
    text: 'Orca could not save the current profile in time. Keep Orca open and try again after saving finishes.'
  },
  restart: {
    key: 'restartReason',
    text: 'Orca could not safely restore the built-in browser after a profile change. Restart Orca before switching profiles.'
  },
  policy: {
    key: 'policyReason',
    text: 'Your organization requires a signed-in profile. Open Orca and choose an eligible profile.'
  },
  changed: {
    key: 'changedReason',
    text: 'The selected profile changed while Orca was preparing the switch. Choose the profile again in Orca.'
  },
  transfer: {
    key: 'transferReason',
    text: 'A project move could not be completed. Open Orca, finish or retry the project move, then try switching again.'
  },
  unknown: {
    key: 'unknownReason',
    text: 'Orca could not complete the requested profile switch. Check the current profile in Orca and try again.'
  }
}

const REFUSAL_REASONS: Record<string, string> = {
  orca_profile_switch_quitting: 'quitting',
  orca_browser_profile_switch_pending: 'busy',
  orca_profile_switch_pending: 'busy',
  orca_profile_store_operation_reentered: 'busy',
  orca_profile_relaunch_pending: 'busy',
  orca_browser_profile_switch_protected_state: 'browser',
  orca_profile_persistence_timeout: 'save',
  orca_profile_window_checkpoint_failed: 'save',
  orca_profile_changed_during_cutover: 'changed',
  orca_profile_rollback_failed: 'restart',
  orca_browser_profile_rollback_failed_restart_required: 'restart',
  orca_profile_owner_unconfirmed_restart_required: 'restart',
  orca_browser_profile_owner_unavailable: 'restart',
  orca_browser_profile_rollback_drain_failed: 'restart',
  orca_browser_profile_teardown_unsupported: 'restart',
  orca_browser_cookie_import_requires_restart: 'restart',
  local_profile_disabled_by_managed_policy: 'policy',
  unknown_orca_profile: 'missing'
}

function profileLaunchFailureOptions(error: unknown): MessageBoxOptions {
  const code = error instanceof Error ? error.message : String(error)
  let reason = REFUSAL_REASONS[code.split(':')[0]] ?? 'unknown'
  if (code.startsWith('[profile-swap] unknown target profile:')) {
    reason = 'missing'
  } else if (code.includes('--orca-profile')) {
    reason = code.includes('startup did not complete') ? 'startup' : 'invalid'
  } else if (code === '[profile-swap] store not initialized') {
    reason = 'startup'
  } else if (code.startsWith('profile_move_') || code.startsWith('Profile move ')) {
    reason = 'transfer'
  }
  const description = REASONS[reason]
  return {
    type: 'warning',
    title: translateMain('profileLauncher.refusedTitle', 'Could not switch profiles'),
    message: translateMain(`profileLauncher.${description.key}`, description.text),
    detail: translateMain('profileLauncher.failureDetails', 'Details: {{code}}', { code }),
    buttons: [translateMain('profileLauncher.close', 'Close')],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  }
}

export async function showProfileLaunchFailure(error: unknown): Promise<void> {
  await app.whenReady()
  console.error('[profile-launch] Refused desktop launch:', error)
  if (!BrowserWindow.getFocusedWindow()) {
    focusExistingWindow()
  }
  const focusedWindow = BrowserWindow.getFocusedWindow()
  const fallbackWindow = state.mainWindow
  const parent =
    focusedWindow ?? (fallbackWindow && !fallbackWindow.isDestroyed() ? fallbackWindow : undefined)
  const options = profileLaunchFailureOptions(error)
  await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options))
}
