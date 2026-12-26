import { isEqual } from "es-toolkit"
import type { LaunchOption, Settings } from "../shared.ts"
import {
  clearProfileState,
  getLaunchOptionState,
  getOrCreateProfile,
  ownValue,
} from "../utils/settings.ts"
import type { SetSettings } from "./types.ts"

export function createProfileActions(
  getSettings: () => Settings,
  setSettings: SetSettings,
) {
  return {
    resetAppLaunchOptionSelection: (appid: string) => {
      setSettings((draft) => {
        const profile = ownValue(draft.profiles, appid)
        if (profile) profile.state = {}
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

        const profile = getOrCreateProfile(draft, appid)
        if (launchOption.valueId) {
          const siblings = draft.launchOptions.filter(
            (item) => item.valueId === launchOption.valueId,
          )
          // Off is a single explicit marker on the first sibling.
          const id = value ? launchOptionId : siblings[0].id
          profile.state = { ...profile.state, [id]: value }
          for (const sibling of siblings) {
            if (sibling.id !== id) delete profile.state[sibling.id]
          }
          return
        }

        if (launchOption.enableGlobally && value) {
          if (ownValue(profile.state, launchOptionId) !== undefined)
            delete profile.state[launchOptionId]
          return
        }
        profile.state = { ...profile.state, [launchOptionId]: value }
      })
    },
    getAppLaunchOptionState: (
      appid: string,
      launchOptionId: string,
      check?: "explicitlyOff",
    ) => {
      const settings = getSettings()
      if (check === "explicitlyOff")
        return (
          ownValue(
            ownValue(settings.profiles, appid)?.state,
            launchOptionId,
          ) === false
        )
      return getLaunchOptionState(settings, appid, launchOptionId)
    },
    setAppValueIdState: (
      appid: string,
      valueId: string,
      selectedLaunchOptionId: string,
      setAsDefault = false,
      reviewed?: LaunchOption[],
    ) => {
      setSettings((draft) => {
        const siblings = draft.launchOptions.filter(
          (item) => item.valueId === valueId,
        )
        // Check the rendered choices both on dispatch and when an earlier
        // failed save causes this recipe to run again.
        if (
          !valueId ||
          !siblings.some((item) => item.id === selectedLaunchOptionId) ||
          (reviewed && !isEqual(siblings, reviewed)) ||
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

        const profile = getOrCreateProfile(draft, appid)
        profile.state = { ...profile.state, [selectedLaunchOptionId]: true }
        for (const sibling of siblings) {
          if (sibling.id !== selectedLaunchOptionId)
            delete profile.state[sibling.id]
        }
      })
    },
    getAppActiveLocalLaunchOptions: (appid: string) => {
      const settings = getSettings()
      const appProfile = ownValue(settings.profiles, appid)
      return settings.launchOptions.filter((item) => {
        if (item.enableGlobally) return false
        if (item.valueId) {
          return getLaunchOptionState(settings, appid, item.id) && !!item.on
        }
        const state = ownValue(appProfile?.state, item.id)
        if (item.requireExplicitSelection && state === undefined) return false
        const isActive = state !== undefined ? state : false
        return isActive ? !!item.on : !!item.off
      })
    },
    getAppActiveGlobalLaunchOptions: (appid: string) => {
      const settings = getSettings()
      const appProfile = ownValue(settings.profiles, appid)
      return settings.launchOptions.filter((item) => {
        if (!item.enableGlobally) return false
        if (item.valueId) {
          return getLaunchOptionState(settings, appid, item.id) && !!item.on
        }
        const state = ownValue(appProfile?.state, item.id)
        const isActive = state !== undefined ? state : true
        return isActive ? !!item.on : !!item.off
      })
    },
    getAppOriginalLaunchOptions: (appid: string) =>
      ownValue(getSettings().profiles, appid)?.originalLaunchOptions || "",
    setAppOriginalLaunchOptions: (appid: string, command: string) => {
      setSettings((draft) => {
        getOrCreateProfile(draft, appid).originalLaunchOptions = command
      })
    },
    getAppDisableAutoManageLaunchOptions: (appid: string) =>
      ownValue(getSettings().profiles, appid)
        ?.disableAutoManageLaunchOptions === true,
    setAppDisableAutoManageLaunchOptions: (appid: string, value: boolean) => {
      setSettings((draft) => {
        if (value)
          getOrCreateProfile(draft, appid).disableAutoManageLaunchOptions = true
        else {
          const profile = ownValue(draft.profiles, appid)
          if (profile) delete profile.disableAutoManageLaunchOptions
        }
      })
    },
    getAppOverrideCommandEnabled: (appid: string) =>
      ownValue(getSettings().profiles, appid)?.overrideCommandEnabled === true,
    setAppOverrideCommandEnabled: (appid: string, value: boolean) => {
      setSettings((draft) => {
        if (value)
          getOrCreateProfile(draft, appid).overrideCommandEnabled = true
        else {
          const profile = ownValue(draft.profiles, appid)
          if (profile) delete profile.overrideCommandEnabled
        }
      })
    },
    getAppOverrideCommand: (appid: string) =>
      ownValue(getSettings().profiles, appid)?.overrideCommand || "",
    setAppOverrideCommand: (appid: string, command: string) => {
      setSettings((draft) => {
        getOrCreateProfile(draft, appid).overrideCommand = command
      })
    },
  }
}
