import { useMutation } from "@tanstack/react-query"
import {
  platformAdapter,
  storeAdapter,
  appLaunchOptionsIncludesSupportedDloCommand,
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

// A skipped scope needs no write. A refused or unacknowledged write needs
// a fresh Steam read before reporting managed status to an API caller.
type ApplyLaunchOptionsResult =
  SetDloLaunchOptionsContext | "unconfirmed" | void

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
  managed: boolean,
): PartialSetDloLaunchOptionsContext {
  if (managed) {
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

async function setDloLaunchOptions(data: SetDloLaunchOptionsData) {
  const [info, hasShellScript] = await Promise.all([
    platformAdapter.getInfo(),
    storeAdapter.isLauncherReady(),
  ])
  const context = await saveOriginalLaunchOptions(
    data.appid,
    getDloLaunchOptionsContext(
      data.currentLaunchOptions,
      data.command,
      appLaunchOptionsIncludesSupportedDloCommand(
        data.currentLaunchOptions,
        info,
      ),
    ),
    hasShellScript,
  )
  if (launchOptionsLifecycle.active && hasShellScript)
    await storeAdapter.writeAppCommand(
      String(data.appid),
      context.currentLaunchOptions,
    )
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
): Promise<ApplyLaunchOptionsResult> {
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
  const context = await saveOriginalLaunchOptions(
    data.appid,
    getDloLaunchOptionsContext(
      snapshot.currentCommand,
      data.command,
      snapshot.status === "managed",
    ),
    hasShellScript,
  )
  const isEligible = () =>
    settingsStore.state.autoManageByScope[snapshot.autoManageScopeId] &&
    !queryClient.getQueryData(getSettingsQueryOptions.queryKey)?.profiles[
      snapshot.profileKey
    ]?.disableAutoManageLaunchOptions
  if (!launchOptionsLifecycle.active || !isEligible()) return
  const next = hasShellScript
    ? context.currentLaunchOptions
    : (context.originalLaunchOptions ?? getAppOriginalLaunchOptions(data.appid))
  const applied = await storeAdapter.writeAppCommandIfCurrent(
    appId,
    snapshot.currentCommand,
    next,
    isEligible,
  )
  return applied ? context : "unconfirmed"
}

export const useApplyLaunchOptionsMutation = () =>
  useMutation<ApplyLaunchOptionsResult, Error, ApplyLaunchOptionsData>({
    mutationFn: applyLaunchOptions,
  })
