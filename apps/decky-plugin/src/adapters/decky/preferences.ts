import type {
  PlatformAdapter,
  PreferencesState,
} from "launch-options-core/adapters"
import { steamPreferences } from "launch-options-core/account-preferences"

const key = "decky-launch-options-settings"

export function accountPreferences(
  account: number | undefined,
  isCurrent: () => boolean,
) {
  return steamPreferences(account, preferences.load, (data) => {
    if (account !== undefined && !isCurrent())
      throw new Error("Library changed. Reload before editing.")
    // Older releases still read the legacy fallback, never the active
    // account's private switches.
    preferences.save({
      ...data,
      autoManageByScope: data.autoManageByScope ?? {},
    })
  })
}

type SavedPreferences = Partial<PreferencesState> & {
  syncedAutoManageByScope?: Record<string, boolean>
  autoManageLaunchOptions?: boolean
  autoManageNonSteamLaunchOptions?: boolean
  autoUpdateLaunchOptions?: boolean
}

export const preferences = {
  load() {
    const raw = localStorage.getItem(key)
    if (!raw) return {}
    const saved: SavedPreferences = JSON.parse(raw)
    if (!saved || typeof saved !== "object" || Array.isArray(saved))
      throw new Error("Invalid plugin preferences")
    const {
      autoManageLaunchOptions,
      autoManageNonSteamLaunchOptions,
      autoUpdateLaunchOptions,
      autoManageByScope,
      syncedAutoManageByScope,
      ...other
    } = saved
    if (
      other.launchOptionSort !== "local-alphabetical" &&
      other.launchOptionSort !== "local-active" &&
      other.launchOptionSort !== "global-alphabetical" &&
      other.launchOptionSort !== "global-active"
    )
      delete other.launchOptionSort
    if (
      autoManageByScope != null &&
      (typeof autoManageByScope !== "object" ||
        Array.isArray(autoManageByScope))
    )
      throw new Error("Invalid automatic management preferences")

    // Older versions preserve unknown keys but only edit the legacy switches.
    // Trust those edits if the scope still matches our last synchronized save.
    const scopes = { ...autoManageByScope }
    const legacy = {
      steam: autoManageLaunchOptions ?? autoUpdateLaunchOptions,
      "steam-non-steam": autoManageNonSteamLaunchOptions,
    }
    for (const [id, value] of Object.entries(legacy)) {
      if (
        (value != null && typeof value !== "boolean") ||
        (scopes[id] != null && typeof scopes[id] !== "boolean")
      ) {
        scopes[id] = false
        continue
      }
      if (
        typeof value === "boolean" &&
        (scopes[id] == null || scopes[id] === syncedAutoManageByScope?.[id])
      )
        scopes[id] = value
    }
    return { ...other, autoManageByScope: scopes }
  },
  save(
    state: Partial<PreferencesState> &
      Pick<PreferencesState, "autoManageByScope">,
  ) {
    // Older plugin releases still read the individual switches.
    localStorage.setItem(
      key,
      JSON.stringify({
        ...state,
        syncedAutoManageByScope: {
          steam: state.autoManageByScope.steam,
          "steam-non-steam": state.autoManageByScope["steam-non-steam"],
        },
        autoManageLaunchOptions: state.autoManageByScope.steam,
        autoManageNonSteamLaunchOptions:
          state.autoManageByScope["steam-non-steam"],
        autoUpdateLaunchOptions: state.autoManageByScope.steam,
      }),
    )
  },
} satisfies PlatformAdapter["preferences"]
