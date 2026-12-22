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
  const savedOriginal = (key: string) =>
    settings.persisted()?.profiles[key]?.originalLaunchOptions ?? ""
  const optedOut = (key: string) =>
    settings.actions.getAppDisableAutoManageLaunchOptions(key)
  const eligible = (snapshot: StoreAppSnapshot) =>
    capabilities.autoManage &&
    scopeEnabled(snapshot) &&
    !optedOut(snapshot.profileKey)

  // A command and its recovery state must have the same owner. Keep the
  // entire read/save/write operation ordered, independently for each app.
  const operations = new Map<string, Promise<unknown>>()
  function serialize<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = operations.get(key) ?? Promise.resolve()
    const result = previous.then(operation, operation)
    operations.set(key, result)
    return result.finally(() => {
      if (operations.get(key) === result) operations.delete(key)
    })
  }

  // A missing response must not block later requests in the public API queue.
  function readApp(
    appId: string,
    automatic: boolean,
  ): Promise<StoreAppSnapshot | undefined> {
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
          if (automatic && !scopeEnabled(snapshot)) finish()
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

    // History is best-effort. The saved profile is required for restoration.
    if (original?.trim() && capabilities.backups)
      void settings.saveBackup(profileKey, original).catch(() => undefined)

    let previousOriginal: string | undefined
    const capture =
      capabilities.originalLaunchOptions &&
      original !== null &&
      (launcherReady || !!original.trim())
    if (capture) {
      await settings.update((draft) => {
        previousOriginal = draft.profiles[profileKey]?.originalLaunchOptions
        draft.profiles[profileKey] = profileFactory({
          ...draft.profiles[profileKey],
          originalLaunchOptions: original,
        })
      })
    }

    if (!isActive()) return
    // Preserve wrappers around an existing launcher. Automatic recovery
    // restores the saved command if the launcher has disappeared.
    let command = currentCommand
    if (launcherReady && original !== null) command = managedCommand
    const recovering = !launcherReady && automatic && original === null
    if (recovering) command = savedOriginal(profileKey)
    if (launcherReady || recovering) {
      const result = await write(
        snapshot,
        command,
        () =>
          allowed() &&
          (!recovering || savedOriginal(profileKey) === command) &&
          (!capture ||
            settings.actions.getAppOriginalLaunchOptions(profileKey) ===
              original),
      )
      // Only a definite refusal permits rollback. Steam can miss the
      // acknowledgement of a successful install, which still needs its original.
      if (result === false && capture && isActive()) {
        await settings.update((draft) => {
          const profile = draft.profiles[profileKey]
          if (!profile || profile.originalLaunchOptions !== original) return
          if (
            previousOriginal === undefined &&
            !Object.keys(profile.state ?? {}).length &&
            Object.keys(profile).every(
              (key) => key === "state" || key === "originalLaunchOptions",
            )
          )
            delete draft.profiles[profileKey]
          else profile.originalLaunchOptions = previousOriginal ?? ""
        })
      }
      if (result !== true) return "unconfirmed" as const
    }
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
    // A queued button click can describe the command from before another
    // Apply. Reject it before it can replace that installation's original.
    const live = await readApp(snapshot.appId, false)
    if (
      !live ||
      !usable(live) ||
      live.currentCommand !== snapshot.currentCommand
    )
      throw new Error("Launch options changed or could not be verified")
    const result = await apply(live, false)
    if (result === "unconfirmed")
      throw new Error("Launch options changed or could not be verified")
    return result
  }

  async function autoApplyIfEligible(appId: string) {
    if (!isActive() || !capabilities.autoManage) return
    await settings.load()
    if (optedOut(store.toProfileKey(appId))) return
    const snapshot = await readApp(appId, true)
    if (!snapshot || !usable(snapshot) || !eligible(snapshot)) return
    return apply(snapshot, true)
  }

  async function restore(snapshot: StoreAppSnapshot, reset: boolean) {
    const { profileKey } = snapshot
    await settings.load()
    const original = savedOriginal(profileKey)
    const allowed = () =>
      snapshot.isAuthoritative &&
      snapshot.status !== "loading" &&
      savedOriginal(profileKey) === original &&
      !eligible(snapshot) &&
      settings.actions.getAppOriginalLaunchOptions(profileKey) === original &&
      (reset
        ? capabilities.reset &&
          snapshot.status === "managed" &&
          !original.trim() &&
          snapshot.isExactManagedCommand
        : capabilities.revert && !!original)
    const command = reset ? "" : original
    if ((await write(snapshot, command, allowed)) !== true)
      throw new Error("Launch options changed or could not be verified")
    await settings.update((draft) => {
      const profile = draft.profiles[profileKey]
      if (profile?.originalLaunchOptions === original)
        profile.originalLaunchOptions = ""
    })
    return command
  }

  return {
    runForProfile: serialize,
    applyManagedCommand: (snapshot: StoreAppSnapshot) =>
      serialize(snapshot.profileKey, () => applyManagedCommand(snapshot)),
    autoApplyIfEligible: (appId: string) =>
      serialize(store.toProfileKey(appId), () => autoApplyIfEligible(appId)),
    revertToOriginal: (snapshot: StoreAppSnapshot) =>
      serialize(snapshot.profileKey, () => restore(snapshot, false)),
    resetToEmpty: (snapshot: StoreAppSnapshot) =>
      serialize(snapshot.profileKey, () => restore(snapshot, true)),
  }
}
