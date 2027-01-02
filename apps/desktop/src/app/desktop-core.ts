import { createLaunchOptionsCore } from "launch-options-core"
import type {
  Notification,
  PlatformAdapter,
  StoreAdapter,
  StoreAppSnapshot,
  OriginalLaunchOptionsBackup,
} from "launch-options-core/adapters"
import { createSettingsService } from "launch-options-core/settings-service"
import { createPreferencesStore } from "launch-options-core/preferences-store"
import {
  isSteamAccount,
  steamPreferences,
} from "launch-options-core/account-preferences"
import {
  profileFactory,
  type Profile,
  type Settings,
} from "launch-options-core/shared"
import {
  normalizeSettings,
  resolveLaunchOptions,
  visibleLaunchOptions,
} from "launch-options-core/utils"
import {
  runnerLibrary,
  runnerHistory,
  settingsKey,
  type RunnerSnapshot,
} from "./runner"
import {
  copyToClipboard,
  formatExecutablePath,
  getDebugLog,
  pickFile,
} from "./desktop-platform"
import { matchesWindowsDirectCommand, steamCommand } from "./options"
import { readOptions, saveOptions, type InstalledGame } from "./steam"

export const autoManageLabel = "Auto-manage launch options"
export const shortcutManageLabel = "Auto-manage Non-Steam App Launch Options"
const scopes = [
  {
    id: "steam",
    label: autoManageLabel,
    description: "Manage app launch options automatically",
    defaultEnabled: true,
  },
  {
    id: "steam-non-steam",
    label: shortcutManageLabel,
    description:
      'Let Decky Launch Options manage the "Launch Options" field for non-Steam apps automatically',
    defaultEnabled: false,
  },
]
const scopeFor = (shortcutId?: string) =>
  shortcutId ? "steam-non-steam" : "steam"
const preferenceKey = "dlo.desktop.preferences"
const preferences = (account?: number) =>
  steamPreferences(
    account,
    () => JSON.parse(localStorage.getItem(preferenceKey) ?? "{}"),
    (value) => localStorage.setItem(preferenceKey, JSON.stringify(value)),
  )
export const libraryPreferences = (account?: number) =>
  createPreferencesStore({ preferences: preferences(account) }, scopes)

export function launcherEnabled(account: number, shortcutId?: string) {
  return libraryPreferences(account).state.autoManageByScope[
    scopeFor(shortcutId)
  ]
}
const appliedCommandKey = (account: number, id: string) =>
  settingsKey(account) + ".applied." + id
function stored(account: number): Settings {
  if (!isSteamAccount(account)) return normalizeSettings()
  return normalizeSettings(
    JSON.parse(localStorage.getItem(settingsKey(account)) ?? "null"),
  )
}

// A change made outside the editor becomes the new original. The last applied
// command can still match even when a global definition has since changed.
function retainedProfile(
  settings: Settings,
  id: string,
  appliedKey: string,
  current: string,
) {
  const profile = settings.profiles[id]
  return profile &&
    (localStorage.getItem(appliedKey) === current ||
      steamCommand(settings, id) === current ||
      (Number(id) >= 0x80000000 &&
        matchesWindowsDirectCommand(settings, id, current)))
    ? profile
    : undefined
}

export function optionCounts(
  account: number,
  apps: InstalledGame[],
  runner?: RunnerSnapshot,
) {
  const counts = new Map<number, number>()
  try {
    const shared = runner && runnerLibrary(runner, account)
    const settings = shared?.settings ?? stored(account)
    const enabled = libraryPreferences(account).state.autoManageByScope
    const visible = visibleLaunchOptions(settings)
    const count = (profile?: Profile) =>
      resolveLaunchOptions(visible, profile).activeOptions.length
    // All untouched apps share the same defaults, including dropdown choices.
    const inherited = count()
    for (const app of apps) {
      const id = String(app.appId)
      const profile = shared
        ? shared.profile(
            id,
            app.launchOptions,
            appliedCommandKey(account, id),
            enabled[scopeFor(app.shortcutId)],
          )
        : retainedProfile(
            settings,
            id,
            appliedCommandKey(account, id),
            app.launchOptions,
          )
      const original = profile
        ? (profile.originalLaunchOptions ?? "")
        : shared
          ? ""
          : app.launchOptions
      const active =
        profile?.state && Object.keys(profile.state).length
          ? count(profile)
          : inherited
      counts.set(app.appId, active + Number(!!original.trim()))
    }
  } catch {
    /* The editor reports invalid settings when opened. */
  }
  return counts
}

export type Catalog = Awaited<ReturnType<typeof openCatalog>>

// Managers own a settings service only. They never subscribe to a game,
// capture its original command or start a Steam synchronization job.
export async function openCatalog(
  account: number,
  writable: boolean,
  events: {
    updateRunner: (snapshot: RunnerSnapshot) => void
    notify: (notification: Notification) => void
    synced: () => void
  },
  runner?: RunnerSnapshot,
) {
  const key = settingsKey(account)
  const shared = runner && runnerLibrary(runner, account)
  let expected = localStorage.getItem(key)
  let data = shared?.settings ?? stored(account)
  async function noProfile(): Promise<never> {
    throw new Error("Backups require a game.")
  }
  const settings = createSettingsService({
    preferences: preferences(account),
    formatExecutablePath: (path) => path,
    getDebugLog,
    async loadSettings() {
      const recovered = await shared?.recover()
      if (shared && recovered) {
        data = recovered
        events.updateRunner(shared.snapshot())
      }
      return data
    },
    async saveSettings(next) {
      if (!writable || !isSteamAccount(account))
        throw new Error("Launch options are read-only.")
      if (shared) events.updateRunner(await shared.saveCatalog(next))
      else {
        if (localStorage.getItem(key) !== expected)
          throw new Error("Library changed. Reload before editing.")
        const serialized = JSON.stringify(next)
        localStorage.setItem(key, serialized)
        expected = serialized
      }
      data = next
      events.synced()
    },
    listBackups: noProfile,
    saveBackup: noProfile,
    deleteBackup: noProfile,
    deleteAllBackups: noProfile,
  })
  await settings.load()
  return {
    settings,
    onNotify: events.notify,
    async flush() {
      // Zag dispatches input changes in a microtask. Include the last edit
      // even when a navigation event occurs in the same turn.
      await Promise.resolve()
      let pending: ReturnType<typeof settings.flush>
      do {
        pending = settings.flush()
        await pending
      } while (pending !== settings.flush())
    },
    dispose: settings.dispose,
  }
}

export type DesktopCore = Awaited<ReturnType<typeof openCore>>
export async function openCore(
  account: number,
  appId: number,
  command: string,
  writable: boolean,
  events: {
    updateRunner?: (snapshot: RunnerSnapshot) => void
    updated: (value: string) => void
    synced: () => void
    notify: (notification: Notification) => void
  },
  runner?: RunnerSnapshot,
  shortcutId?: string,
) {
  writable = writable && isSteamAccount(account)
  const scope = scopeFor(shortcutId)
  const id = String(appId)
  const key = settingsKey(account)
  const appliedKey = appliedCommandKey(account, id)
  // Direct writes have no launcher to distinguish Revert from a previously
  // composed command. Only the former may become Original on another Apply.
  const restoredKey = appliedKey + ".restored"
  function recordWrite(value: string, applied: boolean) {
    if (!launcher) localStorage.setItem(appliedKey, value)
    else localStorage.removeItem(appliedKey)
    if (
      !(windowsShortcut && applied) &&
      !automatic(data) &&
      value &&
      value === data.profiles[id]?.originalLaunchOptions
    )
      localStorage.setItem(restoredKey, value)
    else localStorage.removeItem(restoredKey)
  }
  function needsOriginal() {
    if (!current || data.profiles[id]?.originalLaunchOptions) return false
    const restored = localStorage.getItem(restoredKey) === current
    if (!shared) return restored
    if (shared.status(current) !== "unmanaged") return false
    return windows
      ? restored || !shared.wasDirect(id, current, appliedKey)
      : localStorage.getItem(appliedKey) !== current
  }
  const backupKey = key + ".backups." + id
  const backups = (): OriginalLaunchOptionsBackup[] =>
    isSteamAccount(account)
      ? JSON.parse(localStorage.getItem(backupKey) ?? "[]")
      : []
  let current = command
  const shared = runner && runnerLibrary(runner, account)
  const windows = !!runner?.windowsCommand
  // Windows shortcuts share the account file and history but write direct
  // arguments. The Windows browser simulation has no runner snapshot.
  const launcher = windows && shortcutId ? undefined : shared
  const windowsShortcut = !!shortcutId && !launcher && isSteamAccount(account)
  const compose = (settings: Settings) =>
    steamCommand(settings, id, windows || windowsShortcut)
  let data = shared
    ? { ...shared.settings, profiles: { ...shared.settings.profiles } }
    : stored(account)
  if (shared) {
    const profile = shared.profile(
      id,
      current,
      appliedKey,
      libraryPreferences(account).state.autoManageByScope[scope],
    )
    if (profile) data.profiles[id] = profile
  } else if (!retainedProfile(data, id, appliedKey, current)) {
    data.profiles[id] = profileFactory({
      originalLaunchOptions: current,
      disableAutoManageLaunchOptions:
        data.profiles[id]?.disableAutoManageLaunchOptions,
    })
  }
  const listeners = new Set<(snapshot: StoreAppSnapshot) => void>()
  const snapshot = (): StoreAppSnapshot => {
    const status = shared?.status(current) ?? "unmanaged"
    const exact = launcher ? launcher.exact(current) : current === compose(data)
    // Removing only placeholders can leave a confirmed Apply identical to
    // Original. A later Revert must still allow another explicit Apply.
    const applied =
      windowsShortcut &&
      localStorage.getItem(appliedKey) === current &&
      localStorage.getItem(restoredKey) !== current
    return {
      appId: id,
      profileKey: id,
      autoManageScopeId: scope,
      currentCommand: current,
      status: launcher
        ? status
        : status !== "unmanaged"
          ? "unknown"
          : !exact ||
              (!applied && current === data.profiles[id]?.originalLaunchOptions)
            ? "unmanaged"
            : "managed",
      isExactManagedCommand: exact,
      isAuthoritative: writable,
    }
  }
  const store = {
    id: "steam",
    label: "App library",
    autoManageScopes: scopes,
    capabilities: {
      autoManage: true,
      directCommand: !launcher,
      originalLaunchOptions: true,
      manualApply: true,
      revert: true,
      reset: true,
      overrideCommand: true,
      copyCommand: true,
      backups: true,
      listApps: false,
    },
    toProfileKey: (app) => app,
    isLauncherReady: async () => launcher?.snapshot().ready ?? false,
    getManagedCommand: async () => launcher?.command ?? null,
    subscribeApp(_, listener) {
      listeners.add(listener)
      listener(snapshot())
      return () => listeners.delete(listener)
    },
    async writeAppCommand(app, value, applied = false, verify?: () => void) {
      if (!writable || app !== id)
        throw new Error("Launch options are read-only.")
      await serialize(async () => {
        verify?.()
        if (
          windows &&
          shared &&
          shared.status(value) !== "unmanaged" &&
          (value !== launcher?.command ||
            value === data.profiles[id]?.originalLaunchOptions)
        )
          throw new Error(
            "Original launch options cannot invoke the DLO runner.",
          )
        // The settings save already verified an unchanged shortcut field.
        if ((!shared || (windowsShortcut && applied)) && current === value) {
          recordWrite(current, applied)
          if (windowsShortcut)
            for (const listener of listeners) listener(snapshot())
          return
        }
        const result =
          shared || shortcutId
            ? await saveOptions(
                appId,
                account,
                value,
                current,
                shared?.snapshot().settings,
                shortcutId,
              )
            : await saveOptions(appId, account, value, current)
        if (result.appId !== appId || result.savedValue !== value)
          throw new Error(
            "The client returned a different value. Reload to check the saved options.",
          )
        current = value
        events.updated(value)
        if (!launcher || windows) recordWrite(value, applied)
        for (const listener of listeners) listener(snapshot())
      })
    },
  } satisfies StoreAdapter
  // Core settings and Steam have separate queues. Serialize native requests
  // so an edit during a verified apply sees its newly confirmed Steam value.
  let writes = Promise.resolve()
  function serialize(operation: () => Promise<void>) {
    if (!shared) return operation()
    const result = writes.then(operation)
    writes = result.catch(() => {})
    return result
  }
  let prepared = false
  async function saveShared(next: Settings, enabled = automatic(next)) {
    if (!shared) return
    const result = await shared.save(appId, current, next, enabled, shortcutId)
    prepared = enabled
    events.updateRunner?.(result)
  }
  let lastOriginal = data.profiles[id]?.originalLaunchOptions
  const platform: PlatformAdapter = {
    preferences: preferences(account),
    formatExecutablePath: (path) =>
      formatExecutablePath(path, !!shared && !windows),
    pickFile,
    copyToClipboard,
    getDebugLog,
    async loadSettings() {
      const recovered = await shared?.recover()
      if (shared && recovered) {
        data = recovered
        prepared = false
        events.updateRunner?.(shared.snapshot())
      }
      return data
    },
    async saveSettings(next) {
      if (!writable) throw new Error("Launch options are read-only.")
      if (shared) await serialize(() => saveShared(next))
      else localStorage.setItem(key, JSON.stringify(next))
      const originalChanged =
        next.profiles[id]?.originalLaunchOptions !==
        data.profiles[id]?.originalLaunchOptions
      const overrideChanged =
        next.profiles[id]?.overrideCommand !==
        data.profiles[id]?.overrideCommand
      data = next
      if (!launcher) for (const listener of listeners) listener(snapshot())
      schedule(originalChanged || overrideChanged)
    },
    listBackups: async () =>
      shared
        ? [
            ...(await runnerHistory(
              account,
              appId,
              { action: "list" },
              shortcutId,
            )),
            ...backups(),
          ].sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
        : backups(),
    async saveBackup(_, value) {
      if (!isSteamAccount(account))
        throw new Error("Launch options are read-only.")
      if (shared) {
        await runnerHistory(
          account,
          appId,
          { action: "save", command: value },
          shortcutId,
        )
        return
      }
      const rows = backups()
      if (!value.trim() || rows[0]?.command === value) return
      localStorage.setItem(
        backupKey,
        JSON.stringify([
          {
            id: crypto.randomUUID(),
            date: new Date().toISOString(),
            command: value,
          },
          ...rows,
        ]),
      )
    },
    async deleteBackup(_, backupId) {
      if (!isSteamAccount(account))
        throw new Error("Launch options are read-only.")
      if (shared && backupId.endsWith(".txt")) {
        await runnerHistory(
          account,
          appId,
          { action: "delete", id: backupId },
          shortcutId,
        )
        return
      }
      localStorage.setItem(
        backupKey,
        JSON.stringify(backups().filter((row) => row.id !== backupId)),
      )
    },
    async deleteAllBackups() {
      if (!isSteamAccount(account))
        throw new Error("Launch options are read-only.")
      if (shared)
        await runnerHistory(account, appId, { action: "deleteAll" }, shortcutId)
      localStorage.removeItem(backupKey)
    },
  }
  const core = createLaunchOptionsCore({ store, platform })
  await core.settings.load()
  function automatic(settings: Settings): boolean {
    return (
      !!core.preferences.state.autoManageByScope[scope] &&
      !settings.profiles[id]?.disableAutoManageLaunchOptions
    )
  }
  let wasDisabled = !automatic(data)
  // The optimistic switch changes before native persistence. Cover each
  // opt-in until schedule() takes over, or its own save fails.
  const optIns = new Set<() => void>()
  const stopOptIns = core.settings.store.subscribe(
    ({ prevVal, currentVal }) => {
      if (
        !launcher ||
        !writable ||
        automatic(prevVal) ||
        !automatic(currentVal)
      )
        return
      const finish = core.sync.beginAutomaticApply(id)
      optIns.add(finish)
      const release = () => {
        if (optIns.delete(finish)) finish()
      }
      void core.settings.flush().then(release, release)
    },
  )
  let finishAutomaticApply: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let revision = 0
  let disposed = false
  let pending: Promise<void> = Promise.resolve()
  let failure: Error | undefined
  // The settings store rolls back rejected writes. Only the text field may
  // keep this draft, never the composed command or another app's session.
  let rejectedOriginal: { value: string; error: Error } | undefined
  let originalEdit = 0
  function editOriginal(value: string) {
    if (disposed || !writable || core.settings.isWritePending()) return
    const edit = ++originalEdit
    const unchanged =
      value === core.settings.actions.getAppOriginalLaunchOptions(id)
    rejectedOriginal = undefined
    core.settings.actions.setAppOriginalLaunchOptions(id, value)
    void core.settings.flush().then(
      () => {
        if (unchanged && edit === originalEdit && !disposed && !failure)
          events.synced()
      },
      (reason) => {
        if (disposed || edit !== originalEdit) return
        if (core.settings.committedSettings(reason)) return
        const error =
          reason instanceof Error ? reason : new Error(String(reason))
        rejectedOriginal = { value, error }
        events.notify({
          tone: "error",
          title: "Failed to save launch options",
          body: error.message,
        })
      },
    )
  }
  function schedule(typing = false) {
    if (disposed || !writable) return
    // Include the typing debounce. Superseding edits share the same pending
    // interval until the latest job completes or fails.
    if (launcher && automatic(data))
      finishAutomaticApply ??= core.sync.beginAutomaticApply(id)
    clearTimeout(timer)
    const job = ++revision
    // A discrete edit includes any typed draft and can enter the profile
    // queue immediately. Only typing needs a quiet period for backups.
    if (!typing) {
      timer = undefined
      void commit(job)
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      void commit(job)
    }, 350)
  }
  function commit(job: number) {
    pending = core.sync
      .runForProfile(id, async () => {
        await core.settings.flush()
        if (disposed || job !== revision) return
        const original = data.profiles[id]?.originalLaunchOptions ?? ""
        // Runner saves already backed up the displaced value before publication.
        if (!shared && lastOriginal && original !== lastOriginal)
          await core.settings.saveBackup(id, lastOriginal)
        lastOriginal = original
        if (disposed || job !== revision) return
        if (automatic(data)) {
          // Revert clears the profile's Original after restoring it in Steam.
          // Re-enabling management must capture that field again before Apply.
          if (wasDisabled && needsOriginal()) {
            const restored = current
            await core.settings.update((draft) => {
              const profile = (draft.profiles[id] ??= profileFactory())
              profile.originalLaunchOptions = restored
            })
            return
          }
          wasDisabled = false
          if (shared && !prepared) await serialize(() => saveShared(data))
          if (disposed || job !== revision || !automatic(data)) return
          if (!launcher) await store.writeAppCommand(id, compose(data), true)
          else if (launcher.status(current) === "unmanaged")
            await store.writeAppCommand(id, launcher.command)
        } else {
          wasDisabled = true
          if (!shared) localStorage.setItem(appliedKey, current)
        }
        failure = undefined
        if (!rejectedOriginal) events.synced()
      })
      .catch((error) => {
        failure = error instanceof Error ? error : new Error(String(error))
        events.notify({
          tone: "error",
          title: "Could not update launch options",
          body: failure.message,
        })
      })
      .finally(() => {
        if (job !== revision) return
        finishAutomaticApply?.()
        finishAutomaticApply = undefined
      })
    return pending
  }
  const stopErrors = core.settings.saveError.subscribe(({ currentVal }) => {
    if (currentVal)
      events.notify({
        tone: "error",
        title: "Could not save launch options",
        body: currentVal.message,
      })
  })
  const stop = core.preferences.subscribe(({ prevVal, currentVal }) => {
    if (
      prevVal.autoManageByScope[scope] !== currentVal.autoManageByScope[scope]
    )
      schedule()
  })
  const superseded = new Error("Launcher preparation superseded")
  // Desktop already captured Original when opening this profile. Preserve any
  // edits to it. Installing the runner and writing a direct command both
  // require a durable profile before the native compare-and-set.
  function applyManagedCommand(
    reviewed: StoreAppSnapshot,
    eligible?: () => boolean,
  ) {
    return core.sync.runForProfile(id, async () => {
      await core.settings.flush()
      if (rejectedOriginal) throw rejectedOriginal.error
      const live = snapshot()
      if (
        disposed ||
        (eligible && !eligible()) ||
        !writable ||
        !reviewed.isAuthoritative ||
        reviewed.appId !== id ||
        reviewed.profileKey !== id ||
        reviewed.autoManageScopeId !== scope ||
        reviewed.currentCommand !== current ||
        reviewed.status !== "unmanaged" ||
        live.status !== "unmanaged" ||
        core.settings.isWritePending() ||
        core.settings.hasOriginalConflict(id)
      )
        throw new Error("Launch options changed or could not be verified")
      const original = current
      let version = revision
      let saved = core.settings.flush()
      if (original.trim()) await core.settings.saveBackup(id, original)
      function verifyApply() {
        // Only a newer local edit can replace automatic preparation. Never
        // turn a rejected backup, stale manual Apply or failed write into a skip.
        if (
          eligible &&
          (saved !== core.settings.flush() || version !== revision)
        )
          throw superseded
        if (
          disposed ||
          (eligible && !eligible()) ||
          version !== revision ||
          current !== original ||
          core.settings.isWritePending()
        )
          throw new Error(
            "App launch options changed. Review them before applying.",
          )
      }
      verifyApply()
      // Revert clears Original after the client restores it. A subsequent
      // explicit Apply must capture it again, including in the same session.
      if (needsOriginal()) {
        await core.settings.update((draft) => {
          const profile = (draft.profiles[id] ??= profileFactory())
          profile.originalLaunchOptions = original
        })
        // Only the Original update above may advance the scheduled revision.
        version += 1
        saved = core.settings.flush()
        verifyApply()
      }
      if (shared)
        await serialize(async () => {
          verifyApply()
          await saveShared(data, true)
        })
      else localStorage.setItem(key, JSON.stringify(data))
      verifyApply()
      const value = launcher?.command ?? compose(data)
      await store.writeAppCommand(id, value, true, verifyApply)
      failure = undefined
      events.synced()
      return {
        currentLaunchOptions: value,
        originalLaunchOptions: windows
          ? (data.profiles[id]?.originalLaunchOptions ?? "")
          : original,
        launcherReady: true,
      }
    })
  }
  // Opening a core for inspection is read-only. Only a deliberate visit or
  // Run requests this operation. Use the same backup and checked setter as
  // explicit Apply, without turning a failed visit into a failed edit.
  let preparing: Promise<boolean | "superseded"> | undefined
  function ensureLauncher(isCurrent: () => boolean, refresh = false) {
    if (preparing) return preparing
    if (!launcher || !writable || !automatic(core.settings.store.state))
      return Promise.resolve(false)
    const eligible = () =>
      !disposed &&
      isCurrent() &&
      automatic(core.settings.store.state) &&
      launcherEnabled(account, shortcutId)
    const finish = core.sync.beginAutomaticApply(id)
    preparing = (async () => {
      if (refresh) {
        const before = current
        const live = await readOptions(appId, account, true, shortcutId)
        if (!eligible() || before !== current)
          throw new Error("Launch options changed or could not be verified")
        if (live !== current) {
          // A removed launcher can be reinstalled without replacing Original.
          // Never absorb a different custom field into an open editor.
          if (live && launcher.status(live) !== "managed")
            throw new Error(
              "App launch options changed. Review them before applying.",
            )
          current = live
          events.updated(live)
          for (const listener of listeners) listener(snapshot())
        }
      }
      if (!eligible())
        throw new Error("Launch options changed or could not be verified")
      const reviewed = snapshot()
      if (reviewed.status === "unmanaged")
        await applyManagedCommand(reviewed, eligible)
      return true
    })()
      .catch((error) => {
        if (error === superseded) return "superseded" as const
        throw error
      })
      .finally(() => {
        preparing = undefined
        finish()
      })
    return preparing
  }
  return {
    ...core,
    sync: { ...core.sync, applyManagedCommand },
    automaticEnabled: () => automatic(core.settings.store.state),
    ensureLauncher,
    get preparing() {
      return preparing
    },
    appId: id,
    windowsCommands: windows || !shared,
    windowsShortcut,
    editOriginal: shared ? editOriginal : undefined,
    get rejectedOriginal() {
      return rejectedOriginal?.value
    },
    retryOriginal() {
      // The same native save revalidates the account, app, command and
      // settings file. Do not refresh the expected values on a retry.
      if (rejectedOriginal) editOriginal(rejectedOriginal.value)
    },
    // Managed previews send the live draft to the runner, even when the browser
    // simulates direct writes. Only Windows shortcuts preview a direct write.
    previewSource(): Settings | string {
      const draft = core.settings.store.state
      if (windowsShortcut) {
        // After Revert, Apply will recapture the restored field. Include
        // those arguments in the preview without persisting a draft.
        const profile = draft.profiles[id]
        if (!profile?.originalLaunchOptions && needsOriginal())
          return compose({
            ...draft,
            profiles: {
              ...draft.profiles,
              [id]: profileFactory({
                ...profile,
                originalLaunchOptions: current,
              }),
            },
          })
        return compose(draft)
      }
      return automatic(draft) || launcher?.status(current) === "managed"
        ? draft
        : current
    },
    onNotify: events.notify,
    async flush() {
      // An edit queued behind a Steam write has a settings promise before
      // it reaches schedule(). Drain again only if more work arrived.
      let saving: ReturnType<typeof core.settings.flush>
      let draining: Promise<void>
      do {
        saving = core.settings.flush()
        await saving
        if (timer) {
          clearTimeout(timer)
          timer = undefined
          commit(revision)
        }
        draining = pending
        await draining
        await core.sync.runForProfile(id, async () => {})
      } while (
        timer ||
        draining !== pending ||
        saving !== core.settings.flush()
      )
      if (failure) throw failure
      if (rejectedOriginal) throw rejectedOriginal.error
    },
    dispose() {
      disposed = true
      clearTimeout(timer)
      finishAutomaticApply?.()
      finishAutomaticApply = undefined
      stopOptIns()
      for (const finish of optIns) finish()
      optIns.clear()
      stop()
      stopErrors()
      core.settings.dispose()
    },
  }
}
