import { invoke } from "@tauri-apps/api/core"
import { replaceEqualDeep } from "@tanstack/query-core"
import type { OriginalLaunchOptionsBackup } from "launch-options-core/adapters"
import {
  appLaunchOptionsIsDloCommand,
  classifyCommand,
} from "launch-options-core/dlo-command"
import { profileFactory, type Settings } from "launch-options-core/shared"
import {
  mergeAccountSettings,
  normalizeSettings,
  visibleLaunchOptions,
} from "launch-options-core/utils"
import { isSteamAccount } from "launch-options-core/account-preferences"
import { matchesWindowsDirectCommand, steamCommand } from "./options"

export const runnerCommand = "~/.dlo/run %command%"
export const settingsKey = (account: number) => "dlo.desktop.steam." + account

export interface RunnerSnapshot {
  home: string
  settings: string | null
  ready: boolean
  warning?: string
  windowsCommand?: string
  activeUser?: number
}

function checkAccount(snapshot: RunnerSnapshot, activeUser: number) {
  // Only legacy Linux snapshots may omit the account.
  const linux =
    snapshot.home.startsWith("/") && snapshot.windowsCommand === undefined
  if (
    !isSteamAccount(activeUser) ||
    (!linux && !snapshot.windowsCommand) ||
    (snapshot.activeUser !== activeUser &&
      !(linux && snapshot.activeUser === undefined))
  )
    throw new Error("Library changed. Reload before editing.")
}

export async function readRunner(activeUser: number) {
  const snapshot = await invoke<RunnerSnapshot>("read_runner", { activeUser })
  checkAccount(snapshot, activeUser)
  return snapshot
}

// Never send other apps' profiles or saved account metadata to the runner.
export function previewRunnerCommand(id: string, draft: Settings) {
  const profile = draft.profiles[id]
  return invoke<string>("preview_command", {
    appId: Number(id),
    settings: {
      profiles: profile ? { [id]: profile } : {},
      launchOptions: visibleLaunchOptions(draft),
      environmentVariableMerges: draft.environmentVariableMerges,
    },
  })
}

// Only the native command authorizes Reset. Other spellings, shell wrappers
// and references to the Python entry point must never become Original.
function windowsStatus(command: string, launcher: string) {
  if (command === launcher) return "managed"
  const path = command.replace(/["^]/g, "").replace(/\\/g, "/")
  return /(?:^|[/\s=&|()'])\.dlo\/+(?:\.\/+)*run(?:\.cmd|\.py)?(?=$|[\s'&|()<>;,])/i.test(
    path,
  )
    ? "unknown"
    : "unmanaged"
}

export function runnerHistory(
  activeUser: number,
  appId: number,
  operation:
    | { action: "list" | "deleteAll" }
    | { action: "save"; command: string }
    | { action: "delete"; id: string },
  shortcutId?: string,
) {
  return invoke<OriginalLaunchOptionsBackup[]>("runner_history", {
    activeUser,
    appId,
    operation,
    ...(shortcutId && { shortcutId }),
  })
}

function parse(raw: string | null, file: string) {
  if (raw === null) return {}
  const value = JSON.parse(raw)
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ("profiles" in value && !value.profiles) ||
    ("launchOptions" in value && !value.launchOptions) ||
    "_dloVersion" in value
  )
    throw new Error("Invalid " + file + ". Repair the file before editing.")
  return value
}

// The native snapshot combines the shared catalog and this account's profiles.
export function runnerLibrary(snapshot: RunnerSnapshot, account: number) {
  checkAccount(snapshot, account)
  const key = settingsKey(account)
  const { windowsCommand } = snapshot
  const file = windowsCommand
    ? snapshot.home + "\\.dlo\\stores\\steam\\" + account + "\\settings.json"
    : "~/.dlo/stores/steam/" + account + "/settings.json"
  const short = "~/.dlo/run"
  const info = {
    SHORT_SH_COMMAND_PATH: short,
    FULL_SH_COMMAND_PATH: snapshot.home + "/.dlo/run",
    COMMAND: windowsCommand ?? runnerCommand,
  }
  const status = (command: string) =>
    windowsCommand
      ? windowsStatus(command, windowsCommand)
      : classifyCommand(command, info)
  const recipeLauncher = {
    SHORT_SH_COMMAND_PATH: "~/.dlor/run",
    FULL_SH_COMMAND_PATH: snapshot.home + "/.dlor/run",
    COMMAND: "~/.dlor/run %command%",
  }
  const migrated = key + ".migrated"
  const legacy = localStorage.getItem(key)
  const marker = localStorage.getItem(migrated)
  const pending = legacy !== null && marker !== "true"
  const fromLocal = pending && snapshot.settings === null
  let raw = parse(fromLocal ? legacy : snapshot.settings, file)
  if (pending && !fromLocal) {
    raw = mergeAccountSettings(raw, parse(legacy, file))
    if (!raw)
      throw new Error(
        "Desktop and " +
          file +
          " contain different libraries. Reconcile them before editing. Both copies are unchanged.",
      )
  }
  const settings = normalizeSettings(raw)
  if (legacy && !pending && !snapshot.settings)
    throw new Error(
      "The shared " + file + " is missing. Restore it before editing.",
    )

  // A catalog edit can migrate every profile before its individual Steam
  // field changes. Compare against the old definitions as well as the last
  // confirmed direct write, even if Original was empty.
  let previous: Settings | undefined
  function wasDirect(id: string, current: string, appliedKey: string) {
    if (localStorage.getItem(appliedKey) === current) return true
    if (
      windowsCommand &&
      settings.profiles[id] &&
      matchesWindowsDirectCommand(settings, id, current)
    )
      return true
    if (!legacy) return false
    if (steamCommand(settings, id) === current) return true
    if (!windowsCommand || pending) return false
    previous ??= normalizeSettings(parse(legacy, file))
    return !!previous.profiles[id] && steamCommand(previous, id) === current
  }

  function profile(
    id: string,
    current: string,
    appliedKey: string,
    scopeEnabled: boolean,
  ) {
    const saved = settings.profiles[id]
    // Never capture the launcher itself, including a supported wrapper or
    // an uncertain shell expansion. A missing Steam field is not a request
    // to discard a saved Original or the user's per-app choices.
    if (
      !current ||
      status(current) !== "unmanaged" ||
      (windowsCommand &&
        !saved &&
        localStorage.getItem(appliedKey) === current) ||
      (saved &&
        (!scopeEnabled ||
          saved.disableAutoManageLaunchOptions ||
          wasDirect(id, current, appliedKey)))
    )
      return saved
    return profileFactory({ ...saved, originalLaunchOptions: current })
  }

  let state = snapshot
  let confirmed = settings
  let unverified: { next: Settings; serialized: string } | undefined
  async function persist(
    command: "save_runner_settings" | "save_runner_catalog",
    next: Settings,
    change: { settings: string; [key: string]: unknown },
  ) {
    try {
      await invoke(command, { change })
      confirmed = next
      unverified = undefined
    } catch (error) {
      // Publication of the journal can precede a durability error. Let
      // the settings service's verification read decide whether it landed.
      unverified = { next, serialized: change.settings }
      throw error
    }
  }
  async function recover() {
    const attempt = unverified
    if (!attempt) return
    const live = await readRunner(account)
    if (live.home !== snapshot.home || live.windowsCommand !== windowsCommand)
      throw new Error("Library changed. Reload before editing.")
    if (attempt !== unverified) return
    // Native serialization can reorder object keys. Only adopt an exact
    // match, including metadata, never a competing writer's newer snapshot.
    const submitted = JSON.parse(attempt.serialized)
    const actual = parse(live.settings, file)
    unverified = undefined
    if (replaceEqualDeep(submitted, actual) !== submitted) return
    state = live
    confirmed = attempt.next
    if (pending) localStorage.setItem(migrated, "true")
    return attempt.next
  }
  function recordSave(serialized: string, managed = false) {
    state = { ...state, settings: serialized, ready: managed || state.ready }
    if (managed) delete state.warning
    if (pending) localStorage.setItem(migrated, "true")
    return state
  }
  function checkMigration() {
    if (
      state === snapshot &&
      (localStorage.getItem(key) !== legacy ||
        localStorage.getItem(migrated) !== marker)
    )
      throw new Error("Library changed. Reload before editing.")
  }
  async function saveCatalog(next: Settings) {
    checkMigration()
    const serialized = JSON.stringify({ ...raw, ...next })
    await persist("save_runner_catalog", next, {
      activeUser: account,
      expectedSettings: state.settings,
      settings: serialized,
    })
    return recordSave(serialized)
  }
  async function save(
    appId: number,
    expectedValue: string,
    next: Settings,
    apply: boolean,
    shortcutId?: string,
  ) {
    checkMigration()
    const managed = apply && !(windowsCommand && shortcutId)
    const id = String(appId)
    const existing = status(expectedValue)
    if (
      apply &&
      (existing === "unknown" || (!managed && existing === "managed"))
    )
      throw new Error(
        "Cannot safely identify the existing " +
          (windowsCommand ? "DLO runner" : "~/.dlo/run") +
          " invocation. Check the app’s launch options before applying.",
      )
    const original = next.profiles[id]?.originalLaunchOptions ?? ""
    if (status(original) !== "unmanaged")
      throw new Error("Original launch options cannot invoke the DLO runner.")
    if (windowsCommand && status(steamCommand(next, id, true)) !== "unmanaged")
      throw new Error("Launch options cannot invoke the DLO runner.")
    // Both native hosts must finish these backups before publishing next.
    // Keep the first-save migration set, then protect only a displaced Original.
    const saved = confirmed.profiles[id]?.originalLaunchOptions
    const candidates =
      state === snapshot
        ? [saved, expectedValue, original]
        : saved !== original
          ? [saved]
          : []
    const originals = [...new Set(candidates)].filter(
      (value): value is string =>
        !!value?.trim() && status(value) === "unmanaged",
    )
    const serialized = JSON.stringify({ ...raw, ...next })
    await persist("save_runner_settings", next, {
      activeUser: account,
      appId,
      expectedValue,
      expectedSettings: state.settings,
      settings: serialized,
      managed,
      // Check the effective command, not the whole recipe catalog. A shell
      // expansion or wrapper may still need the recipe launcher.
      needsRecipeRunner:
        managed &&
        !windowsCommand &&
        classifyCommand(steamCommand(next, id), recipeLauncher) !== "unmanaged",
      ...(shortcutId && { shortcutId }),
      originals,
    })
    return recordSave(serialized, managed)
  }

  return {
    settings,
    status,
    profile,
    wasDirect,
    save,
    saveCatalog,
    recover,
    snapshot: () => state,
    exact: (value: string) =>
      windowsCommand
        ? value === windowsCommand
        : appLaunchOptionsIsDloCommand(value, info),
    command: info.COMMAND,
  }
}
