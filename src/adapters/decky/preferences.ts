import type { PlatformAdapter, PreferencesState } from "../../core/adapters"

const key = "decky-launch-options-settings"

type SavedPreferences = Partial<PreferencesState> & {
  autoManageLaunchOptions?: boolean
  autoManageNonSteamLaunchOptions?: boolean
  autoUpdateLaunchOptions?: boolean
}

export const preferences: PlatformAdapter["preferences"] = {
  load() {
    const raw = localStorage.getItem(key)
    if (!raw) return {}
    const {
      autoManageLaunchOptions,
      autoManageNonSteamLaunchOptions,
      autoUpdateLaunchOptions,
      autoManageByScope,
      ...other
    }: SavedPreferences = JSON.parse(raw) ?? {}

    // Prefer explicit scope values, including false. Missing scopes inherit
    // the store's defaults when the preferences store is created.
    const scopes = { ...autoManageByScope }
    const steam = autoManageLaunchOptions ?? autoUpdateLaunchOptions
    if (typeof steam === "boolean") scopes.steam ??= steam
    if (typeof autoManageNonSteamLaunchOptions === "boolean")
      scopes["steam-non-steam"] ??= autoManageNonSteamLaunchOptions
    return { ...other, autoManageByScope: scopes }
  },
  save(state) {
    // Older plugin releases still read the individual switches.
    localStorage.setItem(
      key,
      JSON.stringify({
        ...state,
        autoManageLaunchOptions: state.autoManageByScope.steam,
        autoManageNonSteamLaunchOptions:
          state.autoManageByScope["steam-non-steam"],
        autoUpdateLaunchOptions: state.autoManageByScope.steam,
      }),
    )
  },
}
