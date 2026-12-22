import { FileSelectionType, openFilePicker } from "@decky/api"
import * as api from "../../api"
import type { PlatformAdapter } from "../../core/adapters"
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

  onInfoReady = (listener: (info: Info) => void) => {
    this.infoListeners.add(listener)
    return () => this.infoListeners.delete(listener)
  }

  // Mounted views share getInfo's in-flight request. After the bounded retries,
  // a successful request from another consumer can still wake this view.
  observeInfo(listener: (info: Info) => void) {
    if (this.resolvedInfo) {
      listener(this.resolvedInfo)
      return () => {}
    }

    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = this.onInfoReady((info) => {
      clearTimeout(timer)
      listener(info)
    })
    const load = (attempt: number) => {
      void this.getInfo().catch((error) => {
        if (!active || this.resolvedInfo) return
        if (attempt < 3)
          timer = setTimeout(() => load(attempt + 1), 1000 * 2 ** attempt)
        else console.error("DLO metadata unavailable", error)
      })
    }
    load(0)
    return () => {
      active = false
      clearTimeout(timer)
      unsubscribe()
    }
  }

  getInfo = () => {
    return (this.info ??= api.get_info().then(
      (info) => {
        this.resolvedInfo = info
        for (const listener of this.infoListeners) listener(info)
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
