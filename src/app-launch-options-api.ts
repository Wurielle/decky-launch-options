import {
  getAppLaunchOptionsEventType,
  getLaunchOptionsEventType,
  LaunchOption,
  setAppLaunchOptionsEventType,
} from "./core/shared"
import {
  appLaunchOptionsIncludesSupportedDloCommand,
  launchOptionsLifecycle,
  platformAdapter,
  readAppLaunchOptions,
  storeAdapter,
} from "./adapters/decky"
import { getLaunchOptionState, ownValue } from "./core/utils"
import { createProfileActions } from "./core/settings/profile-actions"
import { settingsService, launchOptionsSyncService } from "./stores"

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
      /** Launch options currently active for this app. */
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

async function handleGetLaunchOptions(): Promise<LaunchOptionsResult> {
  if (!launchOptionsLifecycle.active)
    return fail("Decky Launch Options is unloading")

  const settings = await settingsService.load()

  return {
    ok: true,
    launchOptions: settings.launchOptions.map(serializeLaunchOption),
  }
}

async function handleAppRequest(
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
  const current = await readAppLaunchOptions(appid)
  if (current === undefined) return fail(`unknown app ${appid}`)
  // A UI action may have committed between the load and Steam's reply.
  // Use the confirmed cache, never an optimistic draft from the editor.
  if (!write) settings = settingsService.persisted() ?? settings
  let command = current

  const activeOptions = () =>
    settings.launchOptions
      .filter((item) => getLaunchOptionState(settings, profileKey, item.id))
      .map(serializeLaunchOption)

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
    validateSelection(settings.launchOptions)

    let selectionSaved = false
    try {
      settings = await settingsService.update((draft) => {
        // Pending UI edits and save retries can change the set of valid IDs.
        // Validate the entire request on every replay before applying any toggle.
        validateSelection(draft.launchOptions)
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
      // The preflight field can change during the save. A missing launcher
      // can also leave the field untouched while the original is saved.
      if (context === "unconfirmed" || context?.launcherReady === false)
        observed = await readAppLaunchOptions(appid)
      else if (context) observed = context.currentLaunchOptions
      if (observed === undefined || !launchOptionsLifecycle.active)
        throw new Error(`could not verify launch options for app ${appid}`)
      command = observed
    } catch (error) {
      if (!selectionSaved) {
        const committed = settingsService.committedSettings(error)
        if (!committed) throw error
        settings = committed
      }
      // Keep the v1 error shape while identifying a committed selection.
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        settingsSaved: true,
        appid,
        managed: null,
        launchOptions: activeOptions(),
      }
    }
  }

  return {
    ok: true,
    appid,
    managed: appLaunchOptionsIncludesSupportedDloCommand(command, info),
    launchOptions: activeOptions(),
  }
}

// Watch only the requested original, starting before either queue can stall.
// The first confirmed load establishes the baseline for cold-start requests.
// Once superseded, a request stays stale even if a later edit undoes the first.
function watchOriginal(appid: number) {
  const key = storeAdapter.toProfileKey(String(appid))
  let original: string | undefined
  let changed = false
  const observe = () => {
    const saved = settingsService.persisted()
    if (!saved) return
    original ??= ownValue(saved.profiles, key)?.originalLaunchOptions ?? ""
    if (settingsService.actions.getAppOriginalLaunchOptions(key) !== original)
      changed = true
  }
  observe()
  return {
    unchanged: () => !changed,
    stop: settingsService.store.subscribe(observe),
  }
}

/** Listens for the launch options API events. Returns the function that stops it. */
export function registerAppLaunchOptionsApi() {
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
        write && key !== undefined ? watchOriginal(key) : undefined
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

  const onGetAll = enqueue<LaunchOptionsRequest, LaunchOptionsResult>(
    handleGetLaunchOptions,
  )
  const appKey = (request?: AppLaunchOptionsRequest) =>
    parseAppid(request?.appid)
  const onSet = enqueue<AppLaunchOptionsRequest, AppLaunchOptionsResult>(
    (request, original) => handleAppRequest(request, true, original),
    appKey,
    true,
  )
  const onGet = enqueue<AppLaunchOptionsRequest, AppLaunchOptionsResult>(
    (request) => handleAppRequest(request, false),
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
