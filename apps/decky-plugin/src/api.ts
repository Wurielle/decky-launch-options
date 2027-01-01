import type { OriginalLaunchOptionsBackup } from "launch-options-core/adapters"
import { callable } from "@decky/api"
import { Settings, StoredSettings } from "launch-options-core/shared"

export const get_info = callable<
  [],
  {
    ACTIVE_USER?: number | null
    DECKY_USER_HOME: string
    SETTINGS_FOLDER_NAME: string
    SETTINGS_FOLDER_PATH: string
    SETTINGS_BACKUP_FOLDER_PATH: string
    SETTINGS_PATH: string
    SH_COMMAND_NAME: string
    SHORT_SH_COMMAND_PATH: string
    FULL_SH_COMMAND_PATH: string
    COMMAND: string
    DEBUG_LOG_PATH: string
    BACKUPS_PATH: string
  }
>("get_info")
export const get_settings = callable<
  [expectedAccount?: number],
  StoredSettings | null
>("get_settings")
export const set_settings = callable<
  [settings: Settings, expectedAccount?: number],
  void
>("set_settings")
export const has_shell_script = callable<[], boolean>("has_shell_script")
export const get_debug_log = callable<[], string | null>("get_debug_log")
export const get_shortcut_launch_options = callable<
  [appid: string, expectedAccount?: number],
  string | null
>("get_shortcut_launch_options")
export const backup_original_launch_options = callable<
  [appid: string, command: string, expectedAccount?: number],
  void
>("backup_original_launch_options")
export const get_original_launch_options_backups = callable<
  [appid: string, expectedAccount?: number],
  OriginalLaunchOptionsBackup[]
>("get_original_launch_options_backups")
export const delete_original_launch_options_backup = callable<
  [appid: string, backupId: string, expectedAccount?: number],
  void
>("delete_original_launch_options_backup")
export const delete_original_launch_options_backups = callable<
  [appid: string, expectedAccount?: number],
  void
>("delete_original_launch_options_backups")

export type LogFile = {
  path: string
  content: string
  truncated: boolean
}

export const get_logs_directory = callable<[], string>("get_logs_directory")
export const read_log_file = callable<[path: string], LogFile>("read_log_file")
