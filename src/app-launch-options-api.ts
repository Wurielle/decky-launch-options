import { produce } from "immer"
import {
  getAppLaunchOptionsEventType,
  setAppLaunchOptionsEventType,
} from "./shared"
import {
  appLaunchOptionsIncludesSupportedDloCommand,
  getLaunchOptionState,
  launchOptionsLifecycle,
  normalizeSettings,
  readAppLaunchOptions,
} from "./utils"
import { createProfileActions } from "./settings/profile-actions"
import { applyLaunchOptions } from "./queries/app-launch-options"
import {
  getInfoQueryOptions,
  getSettingsQueryOptions,
  queryClient,
  saveSettings,
} from "./queries/settings"

/** Exposed as window.deckyLaunchOptionsApiVersion so callers can detect support. */
export const appLaunchOptionsApiVersion = 1

export type AppLaunchOptionsRequest = {
  appid: number | string
  /**
   * Set requests only: launch option id -> enabled. Every id must already
   * exist in DLO, so a plugin can switch options the user accepted (for
   * example through dlo-add-launch-options) but cannot add new commands.
   */
  state?: Record<string, boolean>
  onResult?: (result: AppLaunchOptionsResult) => void
}

export type AppLaunchOptionsResult =
  | {
      ok: true
      appid: number
      /** True when the app's launch options run through DLO's command. */
      managed: boolean
      launchOptions: {
        id: string
        name: string
        valueName: string
        /** Commands, so a plugin can recognise an option the user made by hand. */
        on: string
        off: string
        enabled: boolean
      }[]
    }
  | { ok: false; error: string }

const fail = (error: string): AppLaunchOptionsResult => ({ ok: false, error })

function parseAppid(value: unknown) {
  const appid =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value)
        ? Number(value)
        : NaN
  return Number.isInteger(appid) && appid > 0 && appid <= 0xffffffff
    ? appid
    : undefined
}

function isState(value: unknown): value is Record<string, boolean> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((item) => typeof item === "boolean")
  )
}

async function handleRequest(
  request: AppLaunchOptionsRequest | undefined,
  write: boolean,
): Promise<AppLaunchOptionsResult> {
  const appid = parseAppid(request?.appid)
  if (appid === undefined) return fail("appid must be a positive integer")
  if (write && !isState(request?.state))
    return fail("state must map launch option ids to true or false")
  if (!launchOptionsLifecycle.active)
    return fail("Decky Launch Options is unloading")
  // Steam answers an unknown appid with empty details: refuse it before
  // anything is saved for it.
  const current = await readAppLaunchOptions(appid)
  if (current === undefined) return fail(`unknown app ${appid}`)

  let settings = normalizeSettings(
    await queryClient.ensureQueryData(getSettingsQueryOptions),
  )
  const info = await queryClient.ensureQueryData(getInfoQueryOptions)
  let managed = appLaunchOptionsIncludesSupportedDloCommand(current, info)

  if (write) {
    const state = request!.state!
    const unknown = Object.keys(state).filter(
      (id) => !settings.launchOptions.some((item) => item.id === id),
    )
    if (unknown.length)
      return fail(`unknown launch option ids: ${unknown.join(", ")}`)

    // Same reducer as the app page's toggles, so groups and global options
    // keep their usual rules.
    let next = settings
    const { setAppLaunchOptionState } = createProfileActions(
      settings,
      (recipe) => {
        next = produce(next, recipe)
      },
    )
    for (const [id, enabled] of Object.entries(state))
      setAppLaunchOptionState(String(appid), id, enabled)
    if (next !== settings) {
      await saveSettings(next)
      settings = next
    }

    // Options only take effect through DLO's command. Install it the way a
    // visit to the app's page does, so auto-manage settings still apply.
    const context = await applyLaunchOptions({ appid, command: info.COMMAND })
    if (context)
      managed = context.hasShellScript && launchOptionsLifecycle.active
  }

  return {
    ok: true,
    appid,
    managed,
    launchOptions: settings.launchOptions.map((item) => ({
      id: item.id,
      // Saved settings may omit empty fields.
      name: item.name ?? "",
      valueName: item.valueName ?? "",
      on: item.on ?? "",
      off: item.off ?? "",
      enabled: getLaunchOptionState(settings, String(appid), item.id),
    })),
  }
}

/** Listens for the per-app events. Returns the function that stops it. */
export function registerAppLaunchOptionsApi() {
  // Each request reads, changes and saves the whole settings file: run them
  // one at a time so two plugins cannot overwrite each other's change.
  let queue: Promise<unknown> = Promise.resolve()

  const listener = (write: boolean) => (event: Event) => {
    const request = (event as CustomEvent<AppLaunchOptionsRequest>).detail
    const result = queue
      .then(() => handleRequest(request, write))
      .catch((error) => fail(String(error?.message ?? error)))
    queue = result
    void result.then((value) => {
      try {
        if (typeof request?.onResult === "function") request.onResult(value)
      } catch (error) {
        console.error("DLO: onResult callback failed", error)
      }
    })
  }
  const onSet = listener(true)
  const onGet = listener(false)

  window.addEventListener(setAppLaunchOptionsEventType, onSet)
  window.addEventListener(getAppLaunchOptionsEventType, onGet)
  window.deckyLaunchOptionsApiVersion = appLaunchOptionsApiVersion

  return () => {
    window.removeEventListener(setAppLaunchOptionsEventType, onSet)
    window.removeEventListener(getAppLaunchOptionsEventType, onGet)
    delete window.deckyLaunchOptionsApiVersion
  }
}
