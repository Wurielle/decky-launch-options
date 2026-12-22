import { useMutation } from "@tanstack/react-query"
import {
  platformAdapter,
  storeAdapter,
  appLaunchOptionsIncludesDloCommand,
  launchOptionsLifecycle,
} from "../adapters/decky"
import type { StoreAppSnapshot } from "../core/adapters"
import { settingsStore } from "../stores"
import { profileFactory } from "../shared"
import { normalizeSettings } from "../utils"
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
      storeAdapter.toProfileKey(String(appid))
    ]?.originalLaunchOptions ?? ""
  )
}

async function saveOriginalLaunchOptions(
  appid: number,
  partialContext: PartialSetDloLaunchOptionsContext,
  hasShellScript: boolean,
): Promise<SetDloLaunchOptionsContext> {
  const profileKey = storeAdapter.toProfileKey(String(appid))
  const originalLaunchOptions = partialContext.originalLaunchOptions
  if (
    originalLaunchOptions !== null &&
    (hasShellScript || originalLaunchOptions.trim())
  ) {
    if (originalLaunchOptions.trim())
      platformAdapter
        .saveBackup(profileKey, originalLaunchOptions)
        .catch(() => undefined)
    const settings = normalizeSettings(
      await queryClient.ensureQueryData(getSettingsQueryOptions),
    )
    await saveSettings({
      ...settings,
      profiles: {
        ...settings.profiles,
        [profileKey]: profileFactory({
          ...settings.profiles[profileKey],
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

async function applyDloLaunchOptions(
  context: SetDloLaunchOptionsContext | void,
  appid: number,
  missingShellLaunchOptions?: string,
) {
  if (!context || !launchOptionsLifecycle.active) return

  await storeAdapter.writeAppCommand(
    String(appid),
    context.hasShellScript
      ? context.currentLaunchOptions
      : (missingShellLaunchOptions ??
          context.originalLaunchOptions ??
          getAppOriginalLaunchOptions(appid)),
  )
}

async function setDloLaunchOptions(data: SetDloLaunchOptionsData) {
  const context = await saveOriginalLaunchOptions(
    data.appid,
    getDloLaunchOptionsContext(data.currentLaunchOptions, data.command),
    await storeAdapter.isLauncherReady(),
  )
  await applyDloLaunchOptions(context, data.appid, data.currentLaunchOptions)
  return context
}

export const useSetDloLaunchOptionsMutation = () =>
  useMutation<SetDloLaunchOptionsContext, Error, SetDloLaunchOptionsData>({
    mutationFn: setDloLaunchOptions,
  })

// A missing response must not block later requests in the public API queue.
function readAutoManagedApp(
  appId: string,
): Promise<StoreAppSnapshot | undefined> {
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | undefined
    let finished = false
    const finish = (snapshot?: StoreAppSnapshot) => {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      // A store may deliver a cached snapshot synchronously.
      queueMicrotask(() => unsubscribe?.())
      resolve(snapshot)
    }
    const timeout = setTimeout(finish, 5000)
    try {
      unsubscribe = storeAdapter.subscribeApp(appId, (snapshot) => {
        if (
          !settingsStore.state.autoManageByScope[snapshot.autoManageScopeId]
        ) {
          finish()
          return
        }
        if (snapshot.status !== "loading")
          finish(
            snapshot.isAuthoritative && snapshot.status !== "unknown"
              ? snapshot
              : undefined,
          )
      })
    } catch {
      finish()
    }
  })
}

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
  const appId = String(data.appid)
  if (
    settings.profiles[storeAdapter.toProfileKey(appId)]
      ?.disableAutoManageLaunchOptions
  )
    return

  const [snapshot, hasShellScript] = await Promise.all([
    readAutoManagedApp(appId),
    storeAdapter.isLauncherReady(),
  ])
  if (!snapshot) return
  const partialContext =
    snapshot.status === "managed"
      ? {
          currentLaunchOptions: snapshot.currentCommand,
          originalLaunchOptions: null,
        }
      : getDloLaunchOptionsContext(snapshot.currentCommand, data.command)

  const context = await saveOriginalLaunchOptions(
    data.appid,
    partialContext,
    hasShellScript,
  )
  await applyDloLaunchOptions(context, data.appid)
  return context
}

export const useApplyLaunchOptionsMutation = () =>
  useMutation<SetDloLaunchOptionsContext | void, Error, ApplyLaunchOptionsData>(
    {
      mutationFn: applyLaunchOptions,
    },
  )
