import { AppDetails } from "@decky/ui/dist/globals/steam-client/App"
import { useMutation } from "@tanstack/react-query"
import {
  backup_original_launch_options,
  get_shortcut_launch_options,
  has_shell_script,
} from "../api"
import { settingsStore } from "../stores"
import { profileFactory } from "../shared"
import {
  appLaunchOptionsIncludesDloCommand,
  launchOptionsLifecycle,
  normalizeSettings,
  setAppLaunchOptions,
} from "../utils"
import { getSettingsQueryOptions, queryClient, saveSettings } from "./settings"

type SetDloLaunchOptionsData = {
  appid: number
  currentLaunchOptions: string
  command: string
}

type ApplyLaunchOptionsData = { appid: number; command: string }

export type SetDloLaunchOptionsContext = {
  currentLaunchOptions: string
  originalLaunchOptions: string | null
  hasShellScript: boolean
}

type PartialSetDloLaunchOptionsContext = Pick<
  SetDloLaunchOptionsContext,
  "currentLaunchOptions" | "originalLaunchOptions"
>

function getDloLaunchOptionsContext(
  currentLaunchOptions: string,
  command: string,
): PartialSetDloLaunchOptionsContext {
  // Another tool may wrap %command% after DLO's command, e.g.
  // "~/.dlo/run /usr/bin/wrapper %command%": DLO still runs first, so these
  // are not the app's original options.
  const dloCommandPath = command.replace(/\s+%command%$/, "")
  if (
    appLaunchOptionsIncludesDloCommand(currentLaunchOptions, command) ||
    currentLaunchOptions.split(/\s+/).includes(dloCommandPath)
  ) {
    return {
      currentLaunchOptions,
      originalLaunchOptions: null,
    }
  }

  return {
    currentLaunchOptions: command,
    originalLaunchOptions: currentLaunchOptions,
  }
}

function getAppOriginalLaunchOptions(appid: number) {
  return (
    queryClient.getQueryData(getSettingsQueryOptions.queryKey)?.profiles[
      String(appid)
    ]?.originalLaunchOptions ?? ""
  )
}

async function saveOriginalLaunchOptions(
  appid: number,
  partialContext: PartialSetDloLaunchOptionsContext,
  hasShellScript: boolean,
): Promise<SetDloLaunchOptionsContext> {
  const originalLaunchOptions = partialContext.originalLaunchOptions
  if (
    originalLaunchOptions !== null &&
    (hasShellScript || originalLaunchOptions.trim())
  ) {
    if (originalLaunchOptions.trim())
      backup_original_launch_options(
        String(appid),
        originalLaunchOptions,
      ).catch(() => undefined)
    const settings = normalizeSettings(
      await queryClient.ensureQueryData(getSettingsQueryOptions),
    )
    await saveSettings({
      ...settings,
      profiles: {
        ...settings.profiles,
        [appid]: profileFactory({
          ...settings.profiles[String(appid)],
          originalLaunchOptions,
        }),
      },
    })
  }

  return {
    ...partialContext,
    hasShellScript,
  }
}

function applyDloLaunchOptions(
  context: SetDloLaunchOptionsContext | void,
  appid: number,
  missingShellLaunchOptions?: string,
) {
  if (!context || !launchOptionsLifecycle.active) return

  if (context.hasShellScript) {
    setAppLaunchOptions(appid, context.currentLaunchOptions)
  } else {
    setAppLaunchOptions(
      appid,
      missingShellLaunchOptions ??
        context.originalLaunchOptions ??
        getAppOriginalLaunchOptions(appid),
    )
  }
}

async function setDloLaunchOptions(data: SetDloLaunchOptionsData) {
  const context = await saveOriginalLaunchOptions(
    data.appid,
    getDloLaunchOptionsContext(data.currentLaunchOptions, data.command),
    await has_shell_script(),
  )
  applyDloLaunchOptions(context, data.appid, data.currentLaunchOptions)
  return context
}

export const useSetDloLaunchOptionsMutation = () =>
  useMutation<SetDloLaunchOptionsContext, Error, SetDloLaunchOptionsData>({
    mutationFn: setDloLaunchOptions,
  })

/**
 * Puts the DLO command in an app's launch options, as visiting the app's page
 * does. Honors the auto-manage settings, so it can be a no-op.
 */
export async function applyLaunchOptions(
  data: ApplyLaunchOptionsData,
): Promise<SetDloLaunchOptionsContext | void> {
  const settings = normalizeSettings(
    await queryClient.ensureQueryData(getSettingsQueryOptions),
  )
  if (settings.profiles[String(data.appid)]?.disableAutoManageLaunchOptions)
    return

  const [partialContext, hasShellScript] = await Promise.all([
    new Promise<PartialSetDloLaunchOptionsContext | null>((resolve) => {
      let registration: { unregister(): void } | undefined
      let finished = false
      const finish = (value: PartialSetDloLaunchOptionsContext | null) => {
        if (finished) return
        finished = true
        clearTimeout(timeout)
        // RegisterForAppDetails can deliver cached details synchronously.
        queueMicrotask(() => registration?.unregister())
        resolve(value)
      }
      const timeout = setTimeout(() => finish(null), 5000)

      try {
        registration = SteamClient.Apps.RegisterForAppDetails(
          data.appid,
          (details: AppDetails) => {
            if (finished) return
            const appDetails = details as AppDetails & {
              strLaunchOptions?: string
              strShortcutExe?: unknown
            }
            const currentLaunchOptions = appDetails.strLaunchOptions ?? ""
            const isNonSteamApp =
              typeof appDetails.strShortcutExe !== "undefined"
            const shouldAutoManage = isNonSteamApp
              ? settingsStore.state.autoManageNonSteamLaunchOptions
              : settingsStore.state.autoManageLaunchOptions

            if (!shouldAutoManage) {
              finish(null)
              return
            }

            if (isNonSteamApp) {
              finished = true
              clearTimeout(timeout)
              queueMicrotask(() => registration?.unregister())
              get_shortcut_launch_options(String(data.appid)).then(
                (launchOptions) => {
                  if (launchOptions === null) {
                    resolve(null)
                    return
                  }

                  resolve(
                    getDloLaunchOptionsContext(launchOptions, data.command),
                  )
                },
                () => resolve(null),
              )
              return
            }

            finish(
              getDloLaunchOptionsContext(currentLaunchOptions, data.command),
            )
          },
        )
      } catch {
        finish(null)
      }
    }),
    has_shell_script(),
  ])
  if (!partialContext) return

  const context = await saveOriginalLaunchOptions(
    data.appid,
    partialContext,
    hasShellScript,
  )
  applyDloLaunchOptions(context, data.appid)
  return context
}

export const useApplyLaunchOptionsMutation = () =>
  useMutation<SetDloLaunchOptionsContext | void, Error, ApplyLaunchOptionsData>(
    {
      mutationFn: applyLaunchOptions,
    },
  )
