import { FileSelectionType, openFilePicker } from "@decky/api"
import * as api from "../../api"
import type { PlatformAdapter } from "launch-options-core/adapters"
import { copyTextToClipboard } from "../../utils/clipboard"
import { preferences } from "./preferences"

type Info = Awaited<ReturnType<typeof api.get_info>>

export class DeckyPlatformAdapter implements PlatformAdapter {
  loadSettings = api.get_settings
  saveSettings = api.set_settings
  listBackups = api.get_original_launch_options_backups
  saveBackup = api.backup_original_launch_options
  deleteBackup = api.delete_original_launch_options_backup
  deleteAllBackups = api.delete_original_launch_options_backups
  getDebugLog = api.get_debug_log
  readLogFile = api.read_log_file

  async pickLogFile() {
    const directory = await api.get_logs_directory()
    const selected = await openFilePicker(
      FileSelectionType.FILE,
      directory,
      true,
      true,
      undefined,
      ["log"],
      true,
      false,
    )
    return selected.realpath || selected.path || null
  }
  preferences = preferences
  copyToClipboard = copyTextToClipboard
  formatExecutablePath = (path: string) =>
    /[^a-zA-Z0-9_@%+=:,./-]/.test(path)
      ? `'${path.split("'").join(`'"'"'`)}'`
      : path

  // Paths are constant for this plugin instance. Share the in-flight request
  // with Steam subscriptions and allow a failed request to be retried.
  private info?: ReturnType<typeof api.get_info>
  private resolvedInfo?: Info
  private readonly infoListeners = new Set<(info: Info) => void>()

  // Dismount can only use already-resolved metadata. Decky may have stopped
  // the backend before any outstanding requests return.
  get cachedInfo() {
    return this.resolvedInfo
  }

  get canPickFile() {
    return !!this.resolvedInfo?.DECKY_USER_HOME
  }

  // A Steam subscription has already tried getInfo once before subscribing.
  onInfoReady = (listener: (info: Info) => void) => this.watchInfo(listener, 1)

  // Mounted views share getInfo's in-flight request. After the bounded retries,
  // a successful request from another consumer can still wake this view.
  observeInfo(listener: (info: Info) => void) {
    return this.watchInfo(listener, 0)
  }

  private watchInfo(listener: (info: Info) => void, firstAttempt: number) {
    if (this.resolvedInfo) {
      listener(this.resolvedInfo)
      return () => {}
    }

    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const ready = (info: Info) => {
      clearTimeout(timer)
      listener(info)
    }
    this.infoListeners.add(ready)
    const load = (attempt: number) => {
      void this.getInfo().catch((error) => {
        if (!active || this.resolvedInfo) return
        if (attempt < 3) schedule(attempt + 1)
        else console.error("DLO metadata unavailable", error)
      })
    }
    const schedule = (attempt: number) => {
      timer = setTimeout(() => load(attempt), 1000 * 2 ** (attempt - 1))
    }
    if (firstAttempt) schedule(firstAttempt)
    else load(0)
    return () => {
      active = false
      clearTimeout(timer)
      this.infoListeners.delete(ready)
    }
  }

  getInfo = () => (this.info ??= this.loadInfo())

  private async loadInfo() {
    // Decky can leave an RPC pending across a backend restart. Only the
    // winning request may populate the cache or wake the mounted observers.
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("DLO metadata timed out")),
        5000,
      )
    })
    try {
      const info = await Promise.race([api.get_info(), timeout])
      this.resolvedInfo = info
      for (const listener of this.infoListeners) listener(info)
      this.infoListeners.clear()
      return info
    } catch (error) {
      this.info = undefined
      throw error
    } finally {
      clearTimeout(timer)
    }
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
