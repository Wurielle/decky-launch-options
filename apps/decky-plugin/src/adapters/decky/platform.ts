import { FileSelectionType, openFilePicker } from "@decky/api"
import * as api from "../../api"
import type { PlatformAdapter } from "launch-options-core/adapters"
import { copyTextToClipboard } from "../../utils/clipboard"
import { accountPreferences } from "./preferences"
import type { bindSteamAccount } from "./account"
import type { Settings } from "launch-options-core/shared"

type Info = Awaited<ReturnType<typeof api.get_info>>
type SteamSession = Awaited<ReturnType<typeof bindSteamAccount>>

export class DeckyPlatformAdapter implements PlatformAdapter {
  private session: SteamSession
  onSignIn?: (account: number, session: SteamSession) => void

  constructor(session: SteamSession) {
    this.session = session
  }

  get account() {
    return this.session.account
  }

  get awaitingLogin() {
    return !this.account && !this.session.legacy
  }

  get preferences() {
    return accountPreferences(this.account, this.isCurrent)
  }

  private checkingPreferences?: Promise<void>

  // Concurrent changes share a live identity check and apply in request order.
  // Clients with synchronous identity signals can still save immediately.
  savePreferences(save: () => void) {
    const check = this.checkingPreferences ?? this.session.verifyPreferences?.()
    if (!check) return save()
    this.checkingPreferences ??= check.finally(() => {
      this.checkingPreferences = undefined
    })
    return this.checkingPreferences.then(save)
  }

  isCurrent = () => {
    const info = this.cachedInfo
    return (
      this.session.isCurrent() &&
      (!info ||
        !("ACTIVE_USER" in info) ||
        (!!this.account && this.account === info.ACTIVE_USER))
    )
  }

  // A legacy backend does not accept an extra argument. On newer backends
  // the argument is a precondition, never a request to choose an account.
  private async scoped<T>(operation: (...args: [] | [number]) => Promise<T>) {
    const info = this.session.legacy
      ? (this.cachedInfo ?? {})
      : await this.getInfo()
    const account = this.account
    if (!this.isCurrent())
      throw new Error("Library changed. Reload before editing.")
    const result = await ("ACTIVE_USER" in info && account
      ? operation(account)
      : operation())
    if (!this.isCurrent())
      throw new Error("Library changed. Reload before editing.")
    return result
  }

  async signIn() {
    // Decky may initialize before login. Retry on the existing settings load
    // path, but never rebind services that have already owned an account.
    if (this.awaitingLogin) {
      const previous = this.session
      const session = await previous.retry()
      if (this.session === previous && session.account && session.isCurrent()) {
        this.session = session
        try {
          this.onSignIn?.(session.account, session)
        } catch (error) {
          this.session = previous
          throw error
        }
      }
    }
    return this.account
  }
  loadSettings = async () => {
    if (this.awaitingLogin) await this.signIn()
    // loginusers.vdf may still be catching up with a completed Steam login.
    // Re-check the backend on retry, keeping the Steam binding fixed.
    if (
      this.account &&
      this.cachedInfo &&
      "ACTIVE_USER" in this.cachedInfo &&
      this.cachedInfo.ACTIVE_USER !== this.account
    ) {
      this.info = undefined
      this.resolvedInfo = undefined
    }
    return this.scoped(api.get_settings)
  }
  saveSettings = (data: Settings) =>
    this.scoped((...args) => api.set_settings(data, ...args))
  readShortcut = (id: string) =>
    this.scoped((...args) => api.get_shortcut_launch_options(id, ...args))
  listBackups = (id: string) =>
    this.scoped((...args) =>
      api.get_original_launch_options_backups(id, ...args),
    )
  saveBackup = (id: string, value: string) =>
    this.scoped((...args) =>
      api.backup_original_launch_options(id, value, ...args),
    )
  deleteBackup = (id: string, backup: string) =>
    this.scoped((...args) =>
      api.delete_original_launch_options_backup(id, backup, ...args),
    )
  deleteAllBackups = (id: string) =>
    this.scoped((...args) =>
      api.delete_original_launch_options_backups(id, ...args),
    )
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

  // The account-scoped backend merges submitted settings over the catalog.
  // Legacy backends replace the file instead.
  get retainsSettingsMetadata() {
    return !!this.cachedInfo?.ACTIVE_USER
  }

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
