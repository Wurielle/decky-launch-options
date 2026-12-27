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
import {
  profileFactory,
  type Profile,
  type Settings,
} from "launch-options-core/shared"
import {
  normalizeSettings,
  resolveLaunchOptions,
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
const appliedCommandKey = (account: number, id: string) =>
  settingsKey(account) + ".applied." + id
function stored(account: number): Settings {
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
      steamCommand(settings, id) === current)
    ? profile
    : undefined
}

export function optionCounts(account: number, apps: InstalledGame[]) {
  const counts = new Map<number, number>()
  try {
    const settings = stored(account)
    const count = (profile?: Profile) =>
      resolveLaunchOptions(settings.launchOptions, profile).activeOptions.length
    // All untouched apps share the same defaults, including dropdown choices.
    const inherited = count()
    for (const app of apps) {
      const id = String(app.appId)
      const profile = retainedProfile(
        settings,
        id,
        appliedCommandKey(account, id),
        app.launchOptions,
      )
      const original = profile
        ? (profile.originalLaunchOptions ?? "")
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
  const appliedKey = appliedCommandKey(account, id)
  const backupKey = key + ".backups." + id
  const backups = (): OriginalLaunchOptionsBackup[] =>
    JSON.parse(localStorage.getItem(backupKey) ?? "[]")
  let current = command
  let data = stored(account)
  if (!retainedProfile(data, id, appliedKey, current)) {
    data.profiles[id] = profileFactory({
      originalLaunchOptions: current,
      disableAutoManageLaunchOptions:
        data.profiles[id]?.disableAutoManageLaunchOptions,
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
      const originalChanged =
        next.profiles[id]?.originalLaunchOptions !==
        data.profiles[id]?.originalLaunchOptions
      data = next
      schedule(originalChanged)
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
  function managedCommand(settings: Settings) {
    return core.preferences.state.autoManageByScope.steam &&
      !settings.profiles[id]?.disableAutoManageLaunchOptions
      ? steamCommand(settings, id)
      : undefined
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let revision = 0
  let disposed = false
  let pending: Promise<void> = Promise.resolve()
  let failure: Error | undefined
  function schedule(typing = false) {
    if (disposed || !writable) return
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
        if (lastOriginal && original !== lastOriginal)
          await core.settings.saveBackup(id, lastOriginal)
        lastOriginal = original
        if (disposed || job !== revision) return
        const command = managedCommand(data)
        if (command !== undefined) await store.writeAppCommand(id, command)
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
    // Preview the live draft without changing the authoritative Steam snapshot.
    previewCommand: () => managedCommand(core.settings.store.state) ?? current,
    onNotify: events.notify,
    async flush() {
      // A newer change can arrive while a native write is being verified.
      let draining: Promise<void>
      do {
        await core.settings.flush()
        if (timer) {
          clearTimeout(timer)
          timer = undefined
          commit(revision)
        }
        draining = pending
        await draining
        await core.sync.runForProfile(id, async () => {})
      } while (timer || draining !== pending)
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
