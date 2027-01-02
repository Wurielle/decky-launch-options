import {
  getAppLaunchOptionsEventType,
  getLaunchOptionsEventType,
  LaunchOption,
  setAppLaunchOptionsEventType,
} from "launch-options-core/shared"
import {
  appLaunchOptionsIncludesSupportedDloCommand,
  readAppLaunchOptions,
} from "./adapters/decky"
import {
  getEnabledLaunchOptionIds,
  ownValue,
  visibleLaunchOptions,
} from "launch-options-core/utils"
import { createProfileActions } from "launch-options-core/settings/profile-actions"
import type { PluginServices } from "./stores"

/** Exposed as window.deckyLaunchOptionsApiVersion so callers can detect support. */
export const appLaunchOptionsApiVersion = 1

export type LaunchOptionsRequest = {
  onResult?: (result: LaunchOptionsResult) => void
}

export type LaunchOptionsResult =
  | {
      ok: true
      launchOptions: LaunchOption[]
    }
  | { ok: false; error: string }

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
      /** Checked switches and selected dropdown values, including blank choices. */
      launchOptions: LaunchOption[]
    }
  | { ok: false; error: string; settingsSaved?: false }
  | {
      ok: false
      error: string
      settingsSaved: true
      appid: number
      managed: null
      launchOptions: LaunchOption[]
    }

const fail = (error: string): { ok: false; error: string } => ({
  ok: false,
  error,
})

function serializeLaunchOption(item: LaunchOption): LaunchOption {
  return {
    id: item.id,
    // Saved settings may omit empty fields.
    name: item.name ?? "",
    on: item.on ?? "",
    off: item.off ?? "",
    enableGlobally: !!item.enableGlobally,
    group: item.group ?? "",
    valueId: item.valueId ?? "",
    valueName: item.valueName ?? "",
    fallbackValue: !!item.fallbackValue,
    priority: item.priority || 0,
  }
}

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

async function handleGetLaunchOptions({
  settings: settingsService,
  lifecycle: launchOptionsLifecycle,
}: PluginServices): Promise<LaunchOptionsResult> {
  if (!launchOptionsLifecycle.active)
    return fail("Decky Launch Options is unloading")

  const settings = await settingsService.load()

  return {
    ok: true,
    launchOptions: visibleLaunchOptions(settings).map(serializeLaunchOption),
  }
}

// Recovery may immediately verify a write after a transient read failure.
// Bound the extra wait so an orphaned RPC cannot stall this app's queue.
async function waitForVerification<T>(late: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            "Settings save unconfirmed. Read the app again before retrying.",
          ),
        ),
      5000,
    )
  })
  try {
    return await Promise.race([late, deadline])
  } finally {
    clearTimeout(timer)
  }
}

async function handleAppRequest(
  {
    settings: settingsService,
    sync: launchOptionsSyncService,
    platform: platformAdapter,
    store: storeAdapter,
    lifecycle: launchOptionsLifecycle,
  }: PluginServices,
  request: AppLaunchOptionsRequest | undefined,
  write: boolean,
  originalUnchanged?: () => boolean,
): Promise<AppLaunchOptionsResult> {
  const appid = parseAppid(request?.appid)
  if (appid === undefined) return fail("appid must be a positive integer")
  if (write && !isState(request?.state))
    return fail("state must map launch option ids to true or false")
  if (!launchOptionsLifecycle.active)
    return fail("Decky Launch Options is unloading")
  const profileKey = storeAdapter.toProfileKey(String(appid))
  const info = await platformAdapter.getInfo()
  let settings = await settingsService.load()
  // Get must observe Steam after the potentially slow metadata and settings
  // reads. Set still verifies the app before saving anything for it.
  const current = await readAppLaunchOptions(launchOptionsLifecycle, appid)
  if (current === undefined) return fail(`unknown app ${appid}`)
  let command = current

  // The v1 API reports control state, even when an unchecked switch runs Off.
  const selectedOptions = () => {
    const checked = getEnabledLaunchOptionIds(
      visibleLaunchOptions(settings),
      ownValue(settings.profiles, profileKey),
    )
    return settings.launchOptions
      .filter((item) => checked.has(item.id))
      .map(serializeLaunchOption)
  }

  if (write) {
    const selections = Object.entries(request!.state!)
    if (!launchOptionsLifecycle.active)
      return fail("Decky Launch Options is unloading")
    if (settingsService.isWritePending?.())
      return fail("Previous settings write is still pending")

    function validateSelection(options: LaunchOption[]) {
      const ids = new Set(options.map((item) => item.id))
      const unknown = selections
        .filter(([id]) => !ids.has(id))
        .map(([id]) => id)
      if (unknown.length)
        throw new Error(`unknown launch option ids: ${unknown.join(", ")}`)
    }
    validateSelection(visibleLaunchOptions(settings))

    let selectionSaved = false
    try {
      settings = await settingsService.update((draft) => {
        // Pending UI edits and save retries can change the set of valid IDs.
        // Validate the entire request on every replay before applying any toggle.
        validateSelection(visibleLaunchOptions(draft))
        const { setAppLaunchOptionState } = createProfileActions(
          () => draft,
          (recipe) => recipe(draft),
        )
        for (const [id, enabled] of selections)
          setAppLaunchOptionState(profileKey, id, enabled)
      })
      selectionSaved = true

      // Honor the same auto-management settings as visiting the app page.
      let observed: string | undefined
      const context = await launchOptionsSyncService.autoApplyIfEligible(
        String(appid),
        // Even when auto-management is disabled, Steam can change during
        // the settings write. Use the existing post-save observation.
        (value) => {
          observed = value
        },
        originalUnchanged,
      )
      // The setter registration may acknowledge an earlier write after an
      // external edit. Read again for changed fields and uncertain outcomes.
      if (
        context === "unconfirmed" ||
        context?.launcherReady === false ||
        (context && context.currentLaunchOptions !== observed)
      )
        observed = await readAppLaunchOptions(launchOptionsLifecycle, appid)
      else if (context) observed = context.currentLaunchOptions
      if (observed === undefined || !launchOptionsLifecycle.active)
        throw new Error(`could not verify launch options for app ${appid}`)
      command = observed
    } catch (error) {
      let message = error instanceof Error ? error.message : String(error)
      if (!selectionSaved) {
        const late = settingsService.lateCommit(error)
        const committed = late
          ? await waitForVerification(late)
          : settingsService.committedSettings(error)
        if (!committed) {
          if (
            late &&
            launchOptionsLifecycle.active &&
            settingsService.isActive()
          )
            return fail(
              "The requested settings write did not survive recovery.",
            )
          throw error
        }
        settings = committed
        if (late) {
          const warning = settingsService.lateWarning(error)
          message = `${warning ?? "Settings saved after recovery."} Steam launch options were not verified.`
        }
      }
      // The selection can change again while Steam or recovery is pending.
      settings = settingsService.persisted() ?? settings
      // Keep the v1 error shape while identifying a committed selection.
      return {
        ok: false,
        error: message,
        settingsSaved: true,
        appid,
        managed: null,
        launchOptions: selectedOptions(),
      }
    }
  }

  // Both Get and Set can wait on Steam while a UI edit commits. Report the
  // latest confirmed selection and exclude any still-optimistic edits.
  settings = settingsService.persisted() ?? settings
  return {
    ok: true,
    appid,
    managed: appLaunchOptionsIncludesSupportedDloCommand(command, info),
    launchOptions: selectedOptions(),
  }
}

/** Listens for the launch options API events. Returns the function that stops it. */
export function registerAppLaunchOptionsApi(services: PluginServices) {
  const { sync: launchOptionsSyncService } = services
  // Preserve read-after-write ordering per app. The settings service already
  // serializes file writes, so other apps and Get All can read confirmed data.
  const queues = new Map<number, Promise<unknown>>()

  const enqueue = <
    TRequest extends { onResult?: (result: TResult) => void },
    TResult,
  >(
    handler: (
      request: TRequest | undefined,
      originalUnchanged?: () => boolean,
    ) => Promise<TResult>,
    appKey?: (request: TRequest | undefined) => number | undefined,
    write = false,
  ) => {
    return (event: Event) => {
      // Callers can reuse both the detail object and its nested state map
      // immediately after dispatch. Bind the target, intent and callback now.
      const detail = (event as CustomEvent<TRequest>).detail
      const request = detail ? { ...detail } : undefined
      if (request && "state" in request)
        request.state = isState(request.state)
          ? { ...request.state }
          : undefined
      const key = appKey?.(request)
      const original =
        write && key !== undefined
          ? launchOptionsSyncService.watchOriginal(String(key))
          : undefined
      const previous = key === undefined ? undefined : queues.get(key)
      const result = (previous ?? Promise.resolve())
        .then(() => handler(request, original?.unchanged))
        .catch((error) => fail(String(error?.message ?? error)) as TResult)
      if (key !== undefined) queues.set(key, result)
      void result.then((value) => {
        original?.stop()
        if (key !== undefined && queues.get(key) === result) queues.delete(key)
        try {
          if (typeof request?.onResult === "function") request.onResult(value)
        } catch (error) {
          console.error("DLO: onResult callback failed", error)
        }
      })
    }
  }

  const onGetAll = enqueue<LaunchOptionsRequest, LaunchOptionsResult>(() =>
    handleGetLaunchOptions(services),
  )
  const appKey = (request?: AppLaunchOptionsRequest) =>
    parseAppid(request?.appid)
  const onSet = enqueue<AppLaunchOptionsRequest, AppLaunchOptionsResult>(
    (request, original) => handleAppRequest(services, request, true, original),
    appKey,
    true,
  )
  const onGet = enqueue<AppLaunchOptionsRequest, AppLaunchOptionsResult>(
    (request) => handleAppRequest(services, request, false),
    appKey,
  )

  window.addEventListener(getLaunchOptionsEventType, onGetAll)
  window.addEventListener(setAppLaunchOptionsEventType, onSet)
  window.addEventListener(getAppLaunchOptionsEventType, onGet)
  window.deckyLaunchOptionsApiVersion = appLaunchOptionsApiVersion

  return () => {
    window.removeEventListener(getLaunchOptionsEventType, onGetAll)
    window.removeEventListener(setAppLaunchOptionsEventType, onSet)
    window.removeEventListener(getAppLaunchOptionsEventType, onGet)
    delete window.deckyLaunchOptionsApiVersion
  }
}
