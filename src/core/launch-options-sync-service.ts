import { timeoutManager } from "@tanstack/query-core"
import type { StoreAdapter, StoreAppSnapshot } from "./adapters/index.ts"
import type { PreferencesStore } from "./preferences-store.ts"
import type { SettingsService } from "./settings-service.ts"
import { profileFactory } from "./shared.ts"

function usable(snapshot: StoreAppSnapshot) {
  return (
    snapshot.isAuthoritative &&
    (snapshot.status === "managed" || snapshot.status === "unmanaged")
  )
}

export function createLaunchOptionsSyncService(
  store: StoreAdapter,
  settings: SettingsService,
  preferences: PreferencesStore,
  isActive: () => boolean = () => true,
) {
  const { capabilities } = store
  const scopeEnabled = (snapshot: StoreAppSnapshot) =>
    !!preferences.state.autoManageByScope[snapshot.autoManageScopeId]
  const optedOut = (key: string) =>
    settings.actions.getAppDisableAutoManageLaunchOptions(key)
  const eligible = (snapshot: StoreAppSnapshot) =>
    capabilities.autoManage &&
    scopeEnabled(snapshot) &&
    !optedOut(snapshot.profileKey)

  // A missing response must not block later requests in the public API queue.
  function readApp(appId: string): Promise<StoreAppSnapshot | undefined> {
    return new Promise((resolve) => {
      let unsubscribe: (() => void) | undefined
      let finished = false
      const finish = (snapshot?: StoreAppSnapshot) => {
        if (finished) return
        finished = true
        timeoutManager.clearTimeout(timeout)
        // The adapter may synchronously deliver a cached snapshot.
        void Promise.resolve().then(() => unsubscribe?.())
        resolve(snapshot)
      }
      const timeout = timeoutManager.setTimeout(() => finish(), 5000)
      try {
        unsubscribe = store.subscribeApp(appId, (snapshot) => {
          if (!scopeEnabled(snapshot)) finish()
          else if (snapshot.status !== "loading") finish(snapshot)
        })
      } catch {
        finish()
      }
    })
  }

  async function write(
    snapshot: StoreAppSnapshot,
    command: string,
    allowed: () => boolean,
  ) {
    const canWrite = () => isActive() && allowed()
    if (!canWrite()) return false
    if (store.writeAppCommandIfCurrent)
      return store.writeAppCommandIfCurrent(
        snapshot.appId,
        snapshot.currentCommand,
        command,
        canWrite,
      )
    await store.writeAppCommand(snapshot.appId, command)
    return true
  }

  async function apply(snapshot: StoreAppSnapshot, automatic: boolean) {
    const { profileKey, currentCommand } = snapshot
    const [launcherReady, managedCommand] = await Promise.all([
      store.isLauncherReady(),
      store.getManagedCommand(),
    ])
    const allowed = () => !automatic || eligible(snapshot)
    if (!isActive() || !allowed()) return

    const original = snapshot.status === "managed" ? null : currentCommand
    if (!managedCommand) {
      if (automatic) return
      return {
        currentLaunchOptions: currentCommand,
        originalLaunchOptions: original,
        launcherReady: false,
      }
    }

    if (original !== null && (launcherReady || original.trim())) {
      // History is best-effort. The saved profile is required for restoration.
      if (original.trim() && capabilities.backups)
        await settings.saveBackup(profileKey, original).catch(() => undefined)
      if (!isActive() || !allowed()) return
      if (capabilities.originalLaunchOptions) {
        await settings.update((draft) => {
          draft.profiles[profileKey] = profileFactory({
            ...draft.profiles[profileKey],
            originalLaunchOptions: original,
          })
        })
      }
    }

    if (!isActive() || !allowed()) return
    // Preserve wrappers around an existing launcher. Automatic recovery
    // restores the saved command if the launcher has disappeared.
    let command = currentCommand
    if (launcherReady && original !== null) command = managedCommand
    if (!launcherReady && automatic && original === null)
      command = settings.actions.getAppOriginalLaunchOptions(profileKey)
    if (
      (launcherReady || (automatic && original === null)) &&
      !(await write(snapshot, command, allowed))
    )
      return "unconfirmed" as const
    return {
      currentLaunchOptions: command,
      originalLaunchOptions: original,
      launcherReady,
    }
  }

  async function applyManagedCommand(snapshot: StoreAppSnapshot) {
    if (!capabilities.manualApply || !usable(snapshot))
      throw new Error("Cannot apply launch options for this app")
    await settings.load()
    const result = await apply(snapshot, false)
    if (result === "unconfirmed")
      throw new Error("Launch options changed or could not be verified")
    return result
  }

  async function autoApplyIfEligible(appId: string) {
    if (!isActive() || !capabilities.autoManage) return
    await settings.load()
    if (optedOut(store.toProfileKey(appId))) return
    const snapshot = await readApp(appId)
    if (!snapshot || !usable(snapshot) || !eligible(snapshot)) return
    return apply(snapshot, true)
  }

  async function restore(snapshot: StoreAppSnapshot, reset: boolean) {
    const { profileKey } = snapshot
    await settings.load()
    const original = settings.actions.getAppOriginalLaunchOptions(profileKey)
    const allowed = () =>
      usable(snapshot) &&
      !eligible(snapshot) &&
      settings.actions.getAppOriginalLaunchOptions(profileKey) === original &&
      (reset
        ? capabilities.reset &&
          !original.trim() &&
          snapshot.isExactManagedCommand
        : capabilities.revert && !!original)
    const command = reset ? "" : original
    if (!(await write(snapshot, command, allowed)))
      throw new Error("Launch options changed or could not be verified")
    await settings.update((draft) => {
      const profile = draft.profiles[profileKey]
      if (profile?.originalLaunchOptions === original)
        profile.originalLaunchOptions = ""
    })
    return command
  }

  return {
    applyManagedCommand,
    autoApplyIfEligible,
    revertToOriginal: (snapshot: StoreAppSnapshot) => restore(snapshot, false),
    resetToEmpty: (snapshot: StoreAppSnapshot) => restore(snapshot, true),
  }
}
