import { createLaunchOptionsCore } from "launch-options-core"
import type {
  Notification,
  PlatformAdapter,
  PreferencesState,
  StoreAdapter,
  StoreAppSnapshot,
  OriginalLaunchOptionsBackup,
} from "launch-options-core/adapters"
import { createPreferencesStore } from "launch-options-core/preferences-store"
import { profileFactory, type Settings } from "launch-options-core/shared"
import {
  normalizeSettings,
  countActiveLaunchOptions,
  getLaunchOptionState,
} from "launch-options-core/utils"
import { steamCommand } from "./options"
import { saveOptions, type InstalledGame } from "./steam"

const scopes = [
  {
    id: "steam",
    label: "Auto-manage Steam App Launch Options",
    description: "Manage the Launch Options field for Steam apps automatically",
    defaultEnabled: true,
  },
]
const preferenceKey = "dlo.desktop.preferences"
const preferences: PlatformAdapter["preferences"] = {
  load: () => JSON.parse(localStorage.getItem(preferenceKey) ?? "{}"),
  save: (value: PreferencesState) =>
    localStorage.setItem(preferenceKey, JSON.stringify(value)),
}
export const libraryPreferences = () =>
  createPreferencesStore({ preferences }, scopes)
const settingsKey = (account: number) => "dlo.desktop.steam." + account
function stored(account: number): Settings {
  return normalizeSettings(
    JSON.parse(localStorage.getItem(settingsKey(account)) ?? "null"),
  )
}

export function optionCounts(account: number, apps: InstalledGame[]) {
  const counts = new Map<number, number>()
  try {
    const settings = stored(account)
    for (const app of apps) {
      const id = String(app.appId)
      const profile = settings.profiles[id]
      if (profile && steamCommand(settings, id) === app.launchOptions) {
        counts.set(
          app.appId,
          countActiveLaunchOptions(settings.launchOptions, id, (key, option) =>
            getLaunchOptionState(settings, key, option),
          ) + Number(!!profile.originalLaunchOptions.trim()),
        )
      }
    }
  } catch {
    /* The editor reports invalid settings when opened. */
  }
  return counts
}

export type DesktopCore = Awaited<ReturnType<typeof openCore>>
export async function openCore(
  account: number,
  appId: number,
  command: string,
  writable: boolean,
  events: {
    updated: (value: string) => void
    synced: () => void
    notify: (notification: Notification) => void
  },
) {
  const id = String(appId)
  const key = settingsKey(account)
  const appliedKey = key + ".applied." + id
  const backupKey = key + ".backups." + id
  const backups = (): OriginalLaunchOptionsBackup[] =>
    JSON.parse(localStorage.getItem(backupKey) ?? "[]")
  let current = command
  let data = stored(account)
  const previous = data.profiles[id]
  const previousCommand = localStorage.getItem(appliedKey)
  // Retain a composed profile across launches. A change made in Steam is the
  // new original. Merely opening a page must never rewrite the Steam field.
  if (
    !previous ||
    (previousCommand !== current && steamCommand(data, id) !== current)
  ) {
    data.profiles[id] = profileFactory({
      originalLaunchOptions: current,
      disableAutoManageLaunchOptions: previous?.disableAutoManageLaunchOptions,
    })
  }
  const listeners = new Set<(snapshot: StoreAppSnapshot) => void>()
  const snapshot = (): StoreAppSnapshot => {
    const exact = current === steamCommand(data, id)
    return {
      appId: id,
      profileKey: id,
      autoManageScopeId: "steam",
      currentCommand: current,
      status:
        current === data.profiles[id]?.originalLaunchOptions || !exact
          ? "unmanaged"
          : "managed",
      isExactManagedCommand: exact,
      isAuthoritative: writable,
    }
  }
  const store: StoreAdapter = {
    id: "steam",
    label: "Steam",
    autoManageScopes: scopes,
    capabilities: {
      autoManage: true,
      originalLaunchOptions: true,
      manualApply: false,
      revert: true,
      reset: true,
      overrideCommand: false,
      copyCommand: false,
      backups: true,
      listApps: false,
    },
    toProfileKey: (app) => app,
    // There is no separate Decky launcher executable on desktop.
    isLauncherReady: async () => false,
    getManagedCommand: async () => null,
    subscribeApp(_, listener) {
      listeners.add(listener)
      listener(snapshot())
      return () => listeners.delete(listener)
    },
    async writeAppCommand(app, value) {
      if (!writable || app !== id)
        throw new Error("Steam launch options are read-only.")
      if (current === value) {
        localStorage.setItem(appliedKey, current)
        return
      }
      const result = await saveOptions(appId, account, value, current)
      if (result.appId !== appId || result.savedValue !== value)
        throw new Error(
          "Steam returned a different value. Reload to check the saved options.",
        )
      current = value
      events.updated(value)
      localStorage.setItem(appliedKey, value)
      for (const listener of listeners) listener(snapshot())
    },
  }
  let lastOriginal = data.profiles[id].originalLaunchOptions
  const platform: PlatformAdapter = {
    preferences,
    formatExecutablePath: (path) => path,
    getDebugLog: async () => null,
    loadSettings: async () => data,
    async saveSettings(next) {
      if (!writable) throw new Error("Steam launch options are read-only.")
      localStorage.setItem(key, JSON.stringify(next))
      data = next
      schedule()
    },
    listBackups: async () => backups(),
    async saveBackup(_, value) {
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
      localStorage.setItem(
        backupKey,
        JSON.stringify(backups().filter((row) => row.id !== backupId)),
      )
    },
    async deleteAllBackups() {
      localStorage.removeItem(backupKey)
    },
  }
  const core = createLaunchOptionsCore({ store, platform })
  await core.settings.load()
  let timer: ReturnType<typeof setTimeout> | undefined
  let revision = 0
  let disposed = false
  let pending: Promise<void> = Promise.resolve()
  let failure: Error | undefined
  function schedule() {
    if (disposed || !writable) return
    clearTimeout(timer)
    const job = ++revision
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
        if (lastOriginal && original !== lastOriginal)
          await core.settings.saveBackup(id, lastOriginal)
        lastOriginal = original
        if (disposed || job !== revision) return
        if (
          core.preferences.state.autoManageByScope.steam &&
          !data.profiles[id]?.disableAutoManageLaunchOptions
        )
          await store.writeAppCommand(id, steamCommand(data, id))
        else localStorage.setItem(appliedKey, current)
        failure = undefined
        events.synced()
      })
      .catch((error) => {
        failure = error instanceof Error ? error : new Error(String(error))
        events.notify({
          tone: "error",
          title: "Could not update Steam",
          body: failure.message,
        })
      })
    return pending
  }
  const stop = core.preferences.subscribe(({ prevVal, currentVal }) => {
    if (prevVal.autoManageByScope.steam !== currentVal.autoManageByScope.steam)
      schedule()
  })
  return {
    ...core,
    appId: id,
    onNotify: events.notify,
    async flush() {
      // A newer change can arrive while a native write is being verified.
      do {
        await core.settings.flush()
        if (timer) {
          clearTimeout(timer)
          timer = undefined
          commit(revision)
        }
        await pending
        await core.sync.runForProfile(id, async () => {})
      } while (timer)
      if (failure) throw failure
    },
    dispose() {
      disposed = true
      clearTimeout(timer)
      stop()
      core.settings.dispose()
    },
  }
}
