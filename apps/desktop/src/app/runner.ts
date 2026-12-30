import { invoke } from "@tauri-apps/api/core"
import type { OriginalLaunchOptionsBackup } from "launch-options-core/adapters"
import {
  appLaunchOptionsIsDloCommand,
  classifyCommand,
} from "launch-options-core/dlo-command"
import { profileFactory, type Settings } from "launch-options-core/shared"
import { normalizeSettings } from "launch-options-core/utils"
import { steamCommand } from "./options"

export const runnerCommand = "~/.dlo/run %command%"

export interface RunnerSnapshot {
  home: string
  settings: string | null
  ready: boolean
  warning?: string
}

export const readRunner = () => invoke<RunnerSnapshot>("read_runner")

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

function parse(raw: string | null) {
  if (raw === null) return {}
  const value = JSON.parse(raw)
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ("profiles" in value && !value.profiles) ||
    ("launchOptions" in value && !value.launchOptions)
  )
    throw new Error(
      "Invalid ~/.dlo/settings.json. Repair the file before editing.",
    )
  return value
}

// One Linux user library is shared across devices and Steam accounts. Never
// merge two different catalogs implicitly: IDs and global defaults can collide.
export function runnerLibrary(snapshot: RunnerSnapshot, key: string) {
  const short = "~/.dlo/run"
  const info = {
    SHORT_SH_COMMAND_PATH: short,
    FULL_SH_COMMAND_PATH: snapshot.home + "/.dlo/run",
    COMMAND: runnerCommand,
  }
  const status = (command: string) => classifyCommand(command, info)
  const recipeLauncher = {
    SHORT_SH_COMMAND_PATH: "~/.dlor/run",
    FULL_SH_COMMAND_PATH: snapshot.home + "/.dlor/run",
    COMMAND: "~/.dlor/run %command%",
  }
  const migrated = key + ".migrated"
  const legacy = localStorage.getItem(key)
  const pending = legacy && !localStorage.getItem(migrated)
  const raw = parse(snapshot.settings)
  const fromLocal = pending && !snapshot.settings
  const settings = normalizeSettings(fromLocal ? parse(legacy) : raw)
  if (
    pending &&
    snapshot.settings &&
    JSON.stringify(normalizeSettings(parse(legacy))) !==
      JSON.stringify(settings)
  )
    throw new Error(
      "Desktop and ~/.dlo/settings.json contain different libraries. Reconcile them before editing. Both copies are unchanged.",
    )
  if (legacy && !pending && !snapshot.settings)
    throw new Error(
      "The shared ~/.dlo/settings.json is missing. Restore it before editing.",
    )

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
      (saved &&
        (!scopeEnabled ||
          saved.disableAutoManageLaunchOptions ||
          localStorage.getItem(appliedKey) === current ||
          (legacy && steamCommand(settings, id) === current)))
    )
      return saved
    return profileFactory({ ...saved, originalLaunchOptions: current })
  }

  let state = snapshot
  function recordSave(serialized: string, managed = false) {
    state = { ...state, settings: serialized, ready: managed || state.ready }
    if (managed) delete state.warning
    if (pending) localStorage.setItem(migrated, "true")
    return state
  }
  async function saveCatalog(activeUser: number, next: Settings) {
    const serialized = JSON.stringify({ ...raw, ...next })
    await invoke("save_runner_catalog", {
      change: {
        activeUser,
        expectedSettings: state.settings,
        settings: serialized,
      },
    })
    return recordSave(serialized)
  }
  async function save(
    activeUser: number,
    appId: number,
    expectedValue: string,
    next: Settings,
    managed: boolean,
    shortcutId?: string,
  ) {
    const id = String(appId)
    if (managed && status(expectedValue) === "unknown")
      throw new Error(
        "Cannot safely identify the existing ~/.dlo/run invocation. Check the app’s launch options before applying.",
      )
    const original = next.profiles[id]?.originalLaunchOptions ?? ""
    if (status(original) !== "unmanaged")
      throw new Error("Original launch options cannot invoke the DLO runner.")
    const saved = settings.profiles[id]?.originalLaunchOptions
    const originals = [...new Set([saved, expectedValue, original])].filter(
      (value): value is string =>
        !!value?.trim() && status(value) === "unmanaged",
    )
    const serialized = JSON.stringify({ ...raw, ...next })
    await invoke("save_runner_settings", {
      change: {
        activeUser,
        appId,
        expectedValue,
        expectedSettings: state.settings,
        settings: serialized,
        managed,
        // Check the effective command, not the whole recipe catalog. A shell
        // expansion or wrapper may still need the recipe launcher.
        needsRecipeRunner:
          managed &&
          classifyCommand(steamCommand(next, id), recipeLauncher) !==
            "unmanaged",
        ...(shortcutId && { shortcutId }),
        originals: state === snapshot ? originals : [],
      },
    })
    return recordSave(serialized, managed)
  }

  return {
    settings,
    status,
    profile,
    save,
    saveCatalog,
    snapshot: () => state,
    exact: (value: string) => appLaunchOptionsIsDloCommand(value, info),
    command: info.COMMAND,
  }
}
