import { timeoutManager } from "@tanstack/query-core"
import type { StoreAdapter, StoreAppSnapshot } from "./adapters/index.ts"
import type { PreferencesStore } from "./preferences-store.ts"
import type { SettingsService } from "./settings-service.ts"
import { getOrCreateProfile, ownValue } from "./utils/settings.ts"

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
  // Automatic requests can overlap while waiting for recovery or the profile
  // queue. Only the last one settling should reveal a still-missing launcher.
  const automaticApplies = new Map<string, number>()
  const automaticListeners = new Set<(key?: string) => void>()
  function beginAutomaticApply(key: string) {
    function change(delta: number) {
      const previous = automaticApplies.get(key) ?? 0
      const count = previous + delta
      if (count) automaticApplies.set(key, count)
      else automaticApplies.delete(key)
      if (!previous || !count)
        for (const listener of automaticListeners) listener(key)
    }
    change(1)
    return () => change(-1)
  }
  const pendingWrite = () => !!settings.isWritePending?.()
  const originalConflict = (key: string) =>
    !!settings.hasOriginalConflict?.(key)
  // Keep the last field restored by missing-launcher recovery separate from
  // fresh Steam input. A user edit to Original may still be saving at the time.
  const recoveries = new Map<
    string,
    {
      originalLaunchOptions: string
      managedLaunchOptions: string
      autoManageScopeId: string
    }
  >()
  const scopeEnabled = (snapshot: StoreAppSnapshot) =>
    !!ownValue(preferences.state.autoManageByScope, snapshot.autoManageScopeId)
  const savedOriginal = (key: string) =>
    ownValue(settings.persisted()?.profiles, key)?.originalLaunchOptions ?? ""
  // Start at page mount or API dispatch, before metadata or either queue.
  // A cold request takes its baseline from the first confirmed load. An
  // intervening edit stays significant even if it is subsequently undone.
  function watchOriginal(appId: string) {
    const key = store.toProfileKey(appId)
    let original: string | undefined
    let changed = false
    const observe = () => {
      if (!settings.persisted()) return
      original ??= savedOriginal(key)
      if (settings.actions.getAppOriginalLaunchOptions(key) !== original)
        changed = true
    }
    observe()
    return {
      unchanged: () => !changed,
      stop: settings.store.subscribe(observe),
    }
  }
  const optedOut = (key: string) =>
    settings.actions.getAppDisableAutoManageLaunchOptions(key)
  const eligible = (snapshot: StoreAppSnapshot) =>
    capabilities.autoManage &&
    scopeEnabled(snapshot) &&
    !optedOut(snapshot.profileKey)
  // An optimistic opt-in must not authorize a concurrent page visit.
  const automaticEnabled = (snapshot: StoreAppSnapshot) =>
    eligible(snapshot) &&
    !ownValue(settings.persisted()?.profiles, snapshot.profileKey)
      ?.disableAutoManageLaunchOptions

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

  // The host can reserve the first operation for each recovering profile.
  // Wait only for scheduling, never for another profile's writes to finish.
  let scheduled: Promise<void> | undefined
  let resumeCommand:
    | ((
        key: string,
        current: string,
        scope: string,
        explicit: boolean,
      ) => string | null | undefined)
    | undefined
  function afterRecovery<T>(
    key: string,
    operation: (original: string | undefined) => Promise<T>,
  ) {
    // A user can edit the profile while startup or a previous operation
    // holds the queue. On a cold start the first load supplies this value.
    const original = settings.persisted() ? savedOriginal(key) : undefined
    const run = () => operation(original)
    return scheduled
      ? scheduled.then(() => serialize(key, run))
      : serialize(key, run)
  }

  // A stalled readiness check is not evidence that the launcher is missing.
  // Fail without touching Steam and release this app's operation queue.
  async function isLauncherReady(stopped?: Promise<undefined>) {
    let timer: ReturnType<typeof timeoutManager.setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = timeoutManager.setTimeout(
        () => reject(new Error("Launcher check timed out")),
        5000,
      )
    })
    try {
      const checks = [store.isLauncherReady(), timeout]
      if (stopped) checks.push(stopped.then(() => false))
      return await Promise.race(checks)
    } finally {
      timeoutManager.clearTimeout(timer)
    }
  }

  // A missing response must not block later requests in the public API queue.
  function readApp(
    appId: string,
    skipDisabledScope: boolean,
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
          if (finished) return
          if (
            snapshot.appId !== appId ||
            snapshot.profileKey !== store.toProfileKey(appId) ||
            (skipDisabledScope && !scopeEnabled(snapshot))
          )
            finish()
          else if (snapshot.status !== "loading") finish(snapshot)
        })
      } catch {
        finish()
      }
    })
  }

  async function stillCurrent(snapshot: StoreAppSnapshot) {
    const live = await readApp(snapshot.appId, false)
    return (
      !!live &&
      live.isAuthoritative &&
      live.profileKey === snapshot.profileKey &&
      live.autoManageScopeId === snapshot.autoManageScopeId &&
      live.currentCommand === snapshot.currentCommand &&
      (snapshot.status === "unknown" || live.status === snapshot.status) &&
      (!snapshot.isExactManagedCommand || live.isExactManagedCommand)
    )
  }

  async function write(
    snapshot: StoreAppSnapshot,
    command: string,
    allowed: () => boolean,
    onIssued?: () => void,
  ) {
    const canWrite = () =>
      isActive() &&
      !pendingWrite() &&
      !originalConflict(snapshot.profileKey) &&
      store.toProfileKey(snapshot.appId) === snapshot.profileKey &&
      allowed()
    if (!canWrite()) return false
    if (store.writeAppCommandIfCurrent)
      return store.writeAppCommandIfCurrent(
        snapshot.appId,
        snapshot.currentCommand,
        command,
        canWrite,
        snapshot.autoManageScopeId,
        onIssued,
      )
    // Adapters without a conditional setter can at least reject a stale
    // snapshot and recheck preferences after the asynchronous read.
    if (!(await stillCurrent(snapshot)) || !canWrite()) return false
    await store.writeAppCommand(snapshot.appId, command)
    return true
  }

  async function apply(
    snapshot: StoreAppSnapshot,
    automatic: boolean,
    expectedOriginal: string,
    originalUnchanged?: () => boolean,
    currentRequest?: () => boolean,
  ) {
    const { profileKey, currentCommand } = snapshot
    const original = snapshot.status === "managed" ? null : currentCommand
    // History cannot substitute for a restorable profile.
    if (!capabilities.originalLaunchOptions && original) {
      if (automatic) return
      throw new Error("Cannot preserve this app's original launch options")
    }
    const [launcherReady, managedCommand] = await Promise.all([
      isLauncherReady(),
      store.getManagedCommand(),
    ])
    const allowed = () =>
      !pendingWrite() &&
      !originalConflict(profileKey) &&
      (!automatic || automaticEnabled(snapshot)) &&
      (!currentRequest || currentRequest())
    if (!isActive()) return
    // An API caller needs a fresh observation if eligibility changed during
    // readiness. Its earlier snapshot may already have been superseded.
    if (!allowed()) return "unconfirmed" as const

    if (!managedCommand) {
      return {
        currentLaunchOptions: currentCommand,
        originalLaunchOptions: original,
        launcherReady: false,
      }
    }

    // A fresh check can succeed before the host's delayed startup check.
    // Consult the host before capturing a potentially different original.
    const prior = recoveries.get(profileKey)
    if (
      prior &&
      (prior.originalLaunchOptions !== currentCommand ||
        prior.autoManageScopeId !== snapshot.autoManageScopeId)
    )
      recoveries.delete(profileKey)
    const resume = () =>
      recoveries.get(profileKey)?.managedLaunchOptions ??
      resumeCommand?.(
        profileKey,
        currentCommand,
        snapshot.autoManageScopeId,
        !automatic,
      )
    const resumed = original !== null ? resume() : undefined
    if (resumed === null) return "unconfirmed" as const

    let previousOriginal: string | undefined
    // An empty Steam field means the launcher is absent. Only an explicit
    // edit or restore should clear an existing Original. Keep the normal
    // settings preflight, but only back up a non-empty live command.
    const nextOriginal = currentCommand || expectedOriginal
    const capture =
      capabilities.originalLaunchOptions &&
      !resumed &&
      original !== null &&
      (launcherReady || !!original.trim())
    if (capture) {
      // With no launcher there will be no conditional setter. Validate the
      // live field before capturing history and again after the save.
      if (!launcherReady && !(await stillCurrent(snapshot)))
        return "unconfirmed" as const
      const canCapture = () =>
        isActive() &&
        allowed() &&
        savedOriginal(profileKey) === expectedOriginal &&
        settings.actions.getAppOriginalLaunchOptions(profileKey) ===
          expectedOriginal &&
        // A preceding Set may have captured this same field already.
        (original === expectedOriginal ||
          !originalUnchanged ||
          originalUnchanged())
      if (!canCapture()) return "unconfirmed" as const

      if (original.trim() && capabilities.backups) {
        // Never replace Original or the live command without a saved copy.
        await settings.saveBackup(profileKey, original)
        if (!canCapture()) return "unconfirmed" as const
      }

      await settings.update((draft) => {
        previousOriginal = ownValue(
          draft.profiles,
          profileKey,
        )?.originalLaunchOptions
        // A failed predecessor can replay the recipe against another original.
        if ((previousOriginal ?? "") !== expectedOriginal)
          throw new Error("Original launch options changed during Apply")
        getOrCreateProfile(draft, profileKey).originalLaunchOptions =
          nextOriginal
      })
    }

    if (!isActive()) return
    // Preserve wrappers around an existing launcher. Automatic recovery
    // restores the saved command if the launcher has disappeared.
    let command = currentCommand
    if (launcherReady && original !== null)
      command = automatic && resumed ? resumed : managedCommand
    const recovering =
      !launcherReady &&
      automatic &&
      original === null &&
      capabilities.originalLaunchOptions &&
      capabilities.revert
    if (recovering) command = savedOriginal(profileKey)
    if (launcherReady || recovering || capture) {
      const stillAllowed = () =>
        allowed() &&
        (!resumed ||
          (resume() === resumed &&
            (automatic || savedOriginal(profileKey) === expectedOriginal) &&
            savedOriginal(profileKey) ===
              settings.actions.getAppOriginalLaunchOptions(profileKey))) &&
        (!recovering || savedOriginal(profileKey) === command) &&
        (!capture ||
          settings.actions.getAppOriginalLaunchOptions(profileKey) ===
            nextOriginal)
      // Dismount can finish waiting for the host setter before this await
      // resumes. Publish the evidence in the setter's own turn when possible.
      const rememberRecovery = () =>
        recoveries.set(profileKey, {
          originalLaunchOptions: command,
          managedLaunchOptions: currentCommand,
          autoManageScopeId: snapshot.autoManageScopeId,
        })
      const result =
        launcherReady || recovering
          ? await write(
              snapshot,
              command,
              stillAllowed,
              recovering ? rememberRecovery : undefined,
            )
          : (await stillCurrent(snapshot)) && stillAllowed()
      // Only a definite refusal permits rollback. Steam can miss the
      // acknowledgement of a successful install, which still needs its original.
      if (result === false && capture && isActive()) {
        await settings.update((draft) => {
          const profile = ownValue(draft.profiles, profileKey)
          if (!profile || profile.originalLaunchOptions !== nextOriginal) return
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
      if (recovering && result !== false) rememberRecovery()
      else if (result === true && launcherReady) recoveries.delete(profileKey)
      if (result !== true) return "unconfirmed" as const
    }
    return {
      currentLaunchOptions: command,
      originalLaunchOptions: capture ? nextOriginal : original,
      launcherReady,
    }
  }

  async function applyManagedCommand(
    snapshot: StoreAppSnapshot,
    original?: string,
  ) {
    if (!capabilities.manualApply || !usable(snapshot))
      throw new Error("Cannot apply launch options for this app")
    await settings.load()
    if (pendingWrite())
      throw new Error("Previous settings write is still pending")
    if (originalConflict(snapshot.profileKey))
      throw new Error("Original launch options changed during Apply")
    const expectedOriginal = original ?? savedOriginal(snapshot.profileKey)
    // A queued button click can describe the command from before another
    // Apply. Reject it before it can replace that installation's original.
    const live = await readApp(snapshot.appId, false)
    if (
      !live ||
      !usable(live) ||
      live.profileKey !== snapshot.profileKey ||
      live.autoManageScopeId !== snapshot.autoManageScopeId ||
      live.currentCommand !== snapshot.currentCommand
    )
      throw new Error("Launch options changed or could not be verified")
    const result = await apply(live, false, expectedOriginal)
    if (result === "unconfirmed")
      throw new Error("Launch options changed or could not be verified")
    return result
  }

  async function autoApplyIfEligible(
    appId: string,
    original: string | undefined,
    onObserved?: (command: string) => void,
    originalUnchanged?: () => boolean,
    requested?: { snapshot: StoreAppSnapshot; current: () => boolean },
  ) {
    if (!isActive() || !capabilities.autoManage) return
    await settings.load()
    const profileKey = store.toProfileKey(appId)
    if (pendingWrite() || originalConflict(profileKey))
      return "unconfirmed" as const
    const expectedOriginal = original ?? savedOriginal(profileKey)
    if (!onObserved && optedOut(profileKey)) return
    const snapshot = await readApp(appId, !onObserved)
    if (snapshot?.isAuthoritative) onObserved?.(snapshot.currentCommand)
    if (!snapshot || !usable(snapshot) || !automaticEnabled(snapshot)) return
    if (
      requested &&
      (!requested.current() ||
        snapshot.status !== "unmanaged" ||
        snapshot.profileKey !== requested.snapshot.profileKey ||
        snapshot.autoManageScopeId !== requested.snapshot.autoManageScopeId ||
        snapshot.currentCommand !== requested.snapshot.currentCommand)
    )
      return
    return apply(
      snapshot,
      true,
      expectedOriginal,
      originalUnchanged,
      requested?.current,
    )
  }

  async function applyAfterEnable(
    snapshot: StoreAppSnapshot,
    commit: () => Promise<boolean>,
  ) {
    const { appId, profileKey } = snapshot
    // Cover the optimistic update too. A later opt-out cancels this request
    // even if the user opts in again while the first save is outstanding.
    const finish = beginAutomaticApply(profileKey)
    const watch = watchOriginal(appId)
    let cancelled = false
    const stop = settings.store.subscribe(() => {
      if (optedOut(profileKey)) cancelled = true
    })
    const current = () => !cancelled && isActive() && settings.isActive()
    try {
      if (!(await commit()) || !current() || !automaticEnabled(snapshot)) return
      await afterRecovery(profileKey, (original) =>
        autoApplyIfEligible(appId, original, undefined, watch.unchanged, {
          snapshot,
          current,
        }),
      )
    } finally {
      stop()
      watch.stop()
      finish()
    }
  }

  async function restore(
    snapshot: StoreAppSnapshot,
    reset: boolean,
    original: string,
  ) {
    const { profileKey } = snapshot
    if (originalConflict(profileKey))
      throw new Error("Original launch options changed during restore")
    await settings.load()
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
        : capabilities.revert &&
          capabilities.originalLaunchOptions &&
          !!original)
    const command = reset ? "" : original
    if ((await write(snapshot, command, allowed)) !== true)
      throw new Error("Launch options changed or could not be verified")
    if (!reset) {
      // The setter can acknowledge an older write after a newer edit. Only
      // discard Original if a fresh observation confirms it in the same scope.
      const live = await readApp(snapshot.appId, false)
      if (
        !live?.isAuthoritative ||
        live.profileKey !== profileKey ||
        live.autoManageScopeId !== snapshot.autoManageScopeId ||
        live.currentCommand !== command ||
        !isActive() ||
        originalConflict(profileKey) ||
        !allowed()
      )
        throw new Error("Launch options changed or could not be verified")
    }
    recoveries.delete(profileKey)
    await settings.update((draft) => {
      const profile = ownValue(draft.profiles, profileKey)
      if (profile?.originalLaunchOptions === original)
        profile.originalLaunchOptions = ""
    })
    return command
  }

  return {
    isLauncherReady,
    applyAfterEnable,
    // Decky schedules startup recovery only for saved profiles. Stop waiting
    // for other games as soon as each profile has its own queue entry.
    isAutomaticApplyPending: (key: string) =>
      automaticApplies.has(key) ||
      (!!scheduled && !!ownValue(settings.persisted()?.profiles, key)),
    subscribeAutomaticApply(listener: (key?: string) => void) {
      automaticListeners.add(listener)
      return () => automaticListeners.delete(listener)
    },
    beginAutomaticApply,
    recoveries,
    watchOriginal,
    deferApplyUntil(ready: Promise<void>, resume?: typeof resumeCommand) {
      scheduled = ready
      resumeCommand = resume
      for (const listener of automaticListeners) listener()
      const release = () => {
        if (scheduled !== ready) return
        scheduled = undefined
        for (const listener of automaticListeners) listener()
      }
      void ready.then(release, release)
    },
    runForProfile: serialize,
    applyManagedCommand: (snapshot: StoreAppSnapshot) =>
      afterRecovery(snapshot.profileKey, (original) =>
        applyManagedCommand(snapshot, original),
      ),
    autoApplyIfEligible: (
      appId: string,
      onObserved?: (command: string) => void,
      originalUnchanged?: () => boolean,
    ) => {
      const watch = originalUnchanged ? undefined : watchOriginal(appId)
      const key = store.toProfileKey(appId)
      const finish = beginAutomaticApply(key)
      return afterRecovery(key, (original) =>
        autoApplyIfEligible(
          appId,
          original,
          onObserved,
          originalUnchanged ?? watch?.unchanged,
        ),
      ).finally(() => {
        finish()
        watch?.stop()
      })
    },
    revertToOriginal: (
      snapshot: StoreAppSnapshot,
      original = settings.actions.getAppOriginalLaunchOptions(
        snapshot.profileKey,
      ),
    ) =>
      serialize(snapshot.profileKey, () => restore(snapshot, false, original)),
    resetToEmpty: (snapshot: StoreAppSnapshot) => {
      const original = settings.actions.getAppOriginalLaunchOptions(
        snapshot.profileKey,
      )
      return serialize(snapshot.profileKey, () =>
        restore(snapshot, true, original),
      )
    },
  }
}
