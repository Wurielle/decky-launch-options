import { FileSelectionType, openFilePicker } from "@decky/api"
import * as api from "../../api"
import type { PlatformAdapter } from "../../core/adapters"
import { copyTextToClipboard } from "../../utils/clipboard"
import { preferences } from "./preferences"

export class DeckyPlatformAdapter implements PlatformAdapter {
  loadSettings = api.get_settings
  saveSettings = api.set_settings
  listBackups = api.get_original_launch_options_backups
  saveBackup = api.backup_original_launch_options
  deleteBackup = api.delete_original_launch_options_backup
  deleteAllBackups = api.delete_original_launch_options_backups
  getDebugLog = api.get_debug_log
  preferences = preferences
  copyToClipboard = copyTextToClipboard
  formatExecutablePath = (path: string) =>
    /[^a-zA-Z0-9_@%+=:,./-]/.test(path)
      ? `'${path.split("'").join(`'"'"'`)}'`
      : path

  // Paths are constant for this plugin instance. Share the in-flight request
  // with Steam subscriptions and allow a failed request to be retried.
  private info?: ReturnType<typeof api.get_info>
  private resolvedInfo?: Awaited<ReturnType<typeof api.get_info>>
  private readonly infoListeners = new Set<() => void>()

  // Dismount can only use already-resolved metadata. Decky may have stopped
  // the backend before any outstanding requests return.
  get cachedInfo() {
    return this.resolvedInfo
  }

  onInfoReady = (listener: () => void) => {
    this.infoListeners.add(listener)
    return () => this.infoListeners.delete(listener)
  }

  getInfo = () => {
    return (this.info ??= api.get_info().then(
      (info) => {
        this.resolvedInfo = info
        for (const listener of this.infoListeners) listener()
        this.infoListeners.clear()
        return info
      },
      (error) => {
        this.info = undefined
        throw error
      },
    ))
  }

  async pickFile() {
    const { DECKY_USER_HOME } = await this.getInfo()
    if (!DECKY_USER_HOME) return null
    try {
      const result = await openFilePicker(
        FileSelectionType.FILE,
        DECKY_USER_HOME,
        true,
        true,
        undefined,
        undefined,
        false,
        true,
      )
      return result.realpath || result.path || null
    } catch {
      // Decky rejects the promise when the picker is dismissed.
      return null
    }
  }
}
