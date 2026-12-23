import { isEqual } from "es-toolkit"
import { type LaunchOption, profileFactory, type Settings } from "../shared.ts"
import { clearProfileState, getLaunchOptionState } from "../utils/settings.ts"
import type { SetSettings } from "./types.ts"

export function createProfileActions(
  getSettings: () => Settings,
  setSettings: SetSettings,
) {
  return {
    resetAppLaunchOptionSelection: (appid: string) => {
      setSettings((draft) => {
        if (!draft.profiles[appid]) return
        draft.profiles[appid].state = {}
      })
    },
    setAppLaunchOptionState: (
      appid: string,
      launchOptionId: string,
      value: boolean,
      renderedToggle?: LaunchOption,
    ) => {
      setSettings((draft) => {
        const launchOption = draft.launchOptions.find(
          (item) => item.id === launchOptionId,
        )
        // The public API can directly enable a dropdown value. A rendered
        // toggle must never gain that meaning when an earlier detach fails.
        if (
          renderedToggle &&
          (launchOption?.valueId || !isEqual(launchOption, renderedToggle))
        )
          throw new Error("The launch option changed. Toggle it again.")
        if (!launchOption) return

        if (launchOption.valueId) {
          const siblings = draft.launchOptions.filter(
            (item) => item.valueId === launchOption.valueId,
          )
          if (siblings.length === 0) return
          if (!draft.profiles[appid]) {
            draft.profiles[appid] = profileFactory()
          }
          const appProfile = draft.profiles[appid]
          for (const sibling of siblings) {
            delete appProfile.state[sibling.id]
          }
          if (value) {
            appProfile.state[launchOptionId] = true
          } else {
            // Marker: explicit group disabled
            appProfile.state[siblings[0].id] = false
          }
          return
        }

        if (!draft.profiles[appid]) {
          draft.profiles[appid] = profileFactory()
        }
        const appProfile = draft.profiles[appid]
        if (launchOption.enableGlobally && value) {
          delete appProfile.state[launchOptionId]
          return
        }
        appProfile.state[launchOptionId] = value
      })
    },
    getAppLaunchOptionState: (
      appid: string,
      launchOptionId: string,
      check?: "explicitlyOff",
    ) => {
      const settings = getSettings()
      if (check === "explicitlyOff")
        return settings.profiles[appid]?.state?.[launchOptionId] === false
      return getLaunchOptionState(settings, appid, launchOptionId)
    },
    setAppValueIdState: (
      appid: string,
      valueId: string,
      selectedLaunchOptionId: string,
      setAsDefault = false,
      expectedIds?: string[],
    ) => {
      setSettings((draft) => {
        const siblings = draft.launchOptions.filter(
          (item) => item.valueId === valueId,
        )
        // A preceding save can fail after selection, removing the selected
        // copy or changing the scope before this mutation is replayed.
        if (
          !valueId ||
          !siblings.some((item) => item.id === selectedLaunchOptionId) ||
          (expectedIds &&
            (expectedIds.length !== siblings.length ||
              siblings.some((item) => !expectedIds.includes(item.id)))) ||
          siblings.some((item) => item.enableGlobally) !== setAsDefault
        )
          throw new Error("The dropdown changed. Select a value again.")

        if (setAsDefault) {
          siblings.forEach((item) => {
            item.enableGlobally = item.id === selectedLaunchOptionId
          })
          // Clear per-app state across all profiles so the global default takes effect
          // (explicit app state has higher priority than enableGlobally)
          clearProfileState(
            draft,
            siblings.map((item) => item.id),
          )
          return
        }

        if (!draft.profiles[appid]) {
          draft.profiles[appid] = profileFactory()
        }
        const appProfile = draft.profiles[appid]
        // Remove all siblings from state (fall back to enableGlobally/fallbackValue defaults)
        for (const sibling of siblings) {
          delete appProfile.state[sibling.id]
        }
        appProfile.state[selectedLaunchOptionId] = true
      })
    },
    getAppActiveLocalLaunchOptions: (appid: string) => {
      const settings = getSettings()
      const appProfile = settings.profiles[appid]
      return settings.launchOptions.filter((item) => {
        if (item.enableGlobally) return false
        if (item.valueId) {
          return getLaunchOptionState(settings, appid, item.id) && !!item.on
        }
        const state = appProfile?.state?.[item.id]
        if (item.requireExplicitSelection && state === undefined) return false
        const isActive = state !== undefined ? state : false
        return isActive ? !!item.on : !!item.off
      })
    },
    getAppActiveGlobalLaunchOptions: (appid: string) => {
      const settings = getSettings()
      const appProfile = settings.profiles[appid]
      return settings.launchOptions.filter((item) => {
        if (!item.enableGlobally) return false
        if (item.valueId) {
          return getLaunchOptionState(settings, appid, item.id) && !!item.on
        }
        const state = appProfile?.state?.[item.id]
        const isActive = state !== undefined ? state : true
        return isActive ? !!item.on : !!item.off
      })
    },
    getAppOriginalLaunchOptions: (appid: string) =>
      getSettings().profiles[appid]?.originalLaunchOptions || "",
    setAppOriginalLaunchOptions: (appid: string, command: string) => {
      setSettings((draft) => {
        draft.profiles[appid] = profileFactory({
          ...draft.profiles[appid],
          originalLaunchOptions: command,
        })
      })
    },
    getAppDisableAutoManageLaunchOptions: (appid: string) =>
      getSettings().profiles[appid]?.disableAutoManageLaunchOptions === true,
    setAppDisableAutoManageLaunchOptions: (appid: string, value: boolean) => {
      setSettings((draft) => {
        if (!value) {
          if (!draft.profiles[appid]) return
          delete draft.profiles[appid].disableAutoManageLaunchOptions
          return
        }

        draft.profiles[appid] = profileFactory({
          ...draft.profiles[appid],
        })
        draft.profiles[appid].disableAutoManageLaunchOptions = true
      })
    },
    getAppOverrideCommandEnabled: (appid: string) =>
      getSettings().profiles[appid]?.overrideCommandEnabled === true,
    setAppOverrideCommandEnabled: (appid: string, value: boolean) => {
      setSettings((draft) => {
        if (!value) {
          if (!draft.profiles[appid]) return
          delete draft.profiles[appid].overrideCommandEnabled
          return
        }

        draft.profiles[appid] = profileFactory({
          ...draft.profiles[appid],
          overrideCommandEnabled: true,
        })
      })
    },
    getAppOverrideCommand: (appid: string) =>
      getSettings().profiles[appid]?.overrideCommand || "",
    setAppOverrideCommand: (appid: string, command: string) => {
      setSettings((draft) => {
        draft.profiles[appid] = profileFactory({
          ...draft.profiles[appid],
          overrideCommand: command,
        })
      })
    },
  }
}
