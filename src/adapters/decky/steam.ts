import type { StoreAdapter, StoreAppSnapshot } from "../../core/adapters"
import type { AppDetails } from "@decky/ui/dist/globals/steam-client/App"
import type { Profile } from "../../shared"

const appLaunchOptionsUpdatedEventType = "dlo-app-launch-options-updated"

export const launchOptionsLifecycle = { active: true }

export interface DloCommandInfo {
  COMMAND: string
  SHORT_SH_COMMAND_PATH: string
  FULL_SH_COMMAND_PATH: string
}

export interface RestoredAppLaunchOptions {
  originalLaunchOptions: string
  managedLaunchOptions: string
}

type AppLaunchOptionsUpdatedEvent = CustomEvent<{
  appid: number
  launchOptions: string
}>

export function appLaunchOptionsIsDloCommand(
  appLaunchOptions: string,
  info?: { COMMAND: string },
): boolean {
  if (!info) return false

  const command = appLaunchOptions.trim()
  return command === info.COMMAND
}

export function appLaunchOptionsIncludesDloCommand(
  appLaunchOptions: string,
  command: string,
): boolean {
  return appLaunchOptions.includes(command)
}

export function appLaunchOptionsIncludesSupportedDloCommand(
  appLaunchOptions: string,
  info: DloCommandInfo,
): boolean {
  return [
    info.COMMAND,
    info.SHORT_SH_COMMAND_PATH,
    info.FULL_SH_COMMAND_PATH,
  ].some(
    (command) =>
      !!command &&
      appLaunchOptionsIncludesDloCommand(appLaunchOptions, command),
  )
}

function setAppLaunchOptions(appid: number, launchOptions: string) {
  SteamClient.Apps.SetAppLaunchOptions(appid, launchOptions)
  window.dispatchEvent(
    new CustomEvent(appLaunchOptionsUpdatedEventType, {
      detail: { appid, launchOptions },
    }),
  )
}

interface SteamBackend {
  getInfo(): Promise<DloCommandInfo>
  isLauncherReady(): Promise<boolean>
  readShortcut(appId: string): Promise<string | null>
}

const scopeId = (shortcut: boolean) => (shortcut ? "steam-non-steam" : "steam")

export class SteamDeckyStoreAdapter implements StoreAdapter {
  readonly id = "steam"
  readonly label = "Steam"
  readonly capabilities = {
    autoManage: true,
    manualApply: true,
    revert: true,
    reset: true,
    originalLaunchOptions: true,
    overrideCommand: true,
    copyCommand: true,
    backups: true,
    listApps: false,
  }
  readonly autoManageScopes = [
    {
      id: scopeId(false),
      label: "Auto-manage Steam App Launch Options",
      description:
        'Let Decky Launch Options manage the "Launch Options" field for Steam apps automatically',
      defaultEnabled: true,
    },
    {
      id: scopeId(true),
      label: "Auto-manage Non-Steam App Launch Options",
      description:
        'Let Decky Launch Options manage the "Launch Options" field for non-Steam apps automatically',
      defaultEnabled: false,
    },
  ] as const

  private readonly backend: SteamBackend

  constructor(backend: SteamBackend) {
    this.backend = backend
  }

  toProfileKey(appId: string) {
    return appId
  }

  isLauncherReady() {
    return this.backend.isLauncherReady()
  }

  async getManagedCommand() {
    return (await this.backend.getInfo()).COMMAND || null
  }

  async writeAppCommand(appId: string, command: string) {
    setAppLaunchOptions(Number(appId), command)
  }

  subscribeApp(
    appId: string,
    onSnapshot: (snapshot: StoreAppSnapshot) => void,
  ) {
    let active = true
    let revision = 0
    let shortcut: boolean | undefined
    let localCommand: string | undefined
    const info = this.backend.getInfo().catch(() => undefined)

    const publish = async (
      command: string | undefined,
      loading = false,
      fallback = "",
    ) => {
      const current = revision
      const metadata = await info
      if (!active || current !== revision || shortcut === undefined) return
      const isAuthoritative = typeof command === "string"
      const currentCommand = command ?? fallback
      onSnapshot({
        appId,
        profileKey: this.toProfileKey(appId),
        autoManageScopeId: scopeId(shortcut),
        currentCommand,
        isAuthoritative,
        isExactManagedCommand:
          isAuthoritative &&
          appLaunchOptionsIsDloCommand(currentCommand, metadata),
        status: loading
          ? "loading"
          : !isAuthoritative || !metadata
            ? "unknown"
            : appLaunchOptionsIncludesSupportedDloCommand(
                  currentCommand,
                  metadata,
                )
              ? "managed"
              : "unmanaged",
      })
    }

    const onWrite = (event: Event) => {
      const { detail } = event as AppLaunchOptionsUpdatedEvent
      if (detail.appid >>> 0 !== Number(appId) >>> 0) return
      revision++
      localCommand = detail.launchOptions
      void publish(localCommand)
    }
    const registration = SteamClient.Apps.RegisterForAppDetails(
      Number(appId),
      (details: AppDetails) => {
        if (!active) return
        const current = ++revision
        shortcut = typeof details.strShortcutExe !== "undefined"
        if (!shortcut) {
          void publish(details.strLaunchOptions)
          return
        }
        // shortcuts.vdf can lag behind a local write until Steam flushes it.
        if (localCommand !== undefined) {
          void publish(localCommand)
          return
        }
        void publish(undefined, true)
        void this.backend
          .readShortcut(appId)
          .catch(() => null)
          .then((command) => {
            if (active && current === revision)
              void publish(
                command ?? undefined,
                false,
                details.strLaunchOptions,
              )
          })
      },
    )
    window.addEventListener(appLaunchOptionsUpdatedEventType, onWrite)
    return () => {
      active = false
      window.removeEventListener(appLaunchOptionsUpdatedEventType, onWrite)
      registration.unregister()
    }
  }
}

// Use Steam's live shortcut field here: the backend may already have stopped
// when Decky dismounts the frontend, and shortcuts.vdf may not be flushed yet.
function updateAppLaunchOptions(
  appid: number,
  update: (current: string, isNonSteamApp: boolean) => string | undefined,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let registration: { unregister(): void } | undefined
    let finished = false
    let expected: string | undefined
    const finish = () => {
      finished = true
      clearTimeout(timeout)
      // RegisterForAppDetails can also deliver a cached result synchronously.
      queueMicrotask(() => registration?.unregister())
      resolve()
    }
    const timeout = setTimeout(finish, 5000)
    try {
      registration = SteamClient.Apps.RegisterForAppDetails(
        appid,
        (details: AppDetails) => {
          if (finished) return
          try {
            const isNonSteamApp = typeof details.strShortcutExe !== "undefined"
            const current = isNonSteamApp
              ? details.strShortcutLaunchOptions
              : details.strLaunchOptions
            // The setter returns before Steam publishes the change. Keep the
            // subscription until it does, so startup cannot read the old value.
            if (expected !== undefined) {
              if (current === expected) finish()
              return
            }
            if (typeof current === "string") {
              const next = update(current, isNonSteamApp)
              if (next !== undefined && next !== current) {
                expected = next
                setAppLaunchOptions(appid, next)
                return
              }
            }
            finish()
          } catch (error) {
            reject(error)
            finish()
          }
        },
      )
    } catch (error) {
      reject(error)
      finish()
    }
  })
}

/** Reads an app's live launch options, or undefined if Steam does not answer. */
export async function readAppLaunchOptions(
  appid: number,
): Promise<string | undefined> {
  let launchOptions: string | undefined
  await updateAppLaunchOptions(appid, (current) => {
    launchOptions = current
    return undefined
  })
  return launchOptions
}

export async function restoreAppLaunchOptions(
  appid: number,
  profile: Profile,
  info?: DloCommandInfo,
): Promise<RestoredAppLaunchOptions | undefined> {
  if (!info) return
  let restored: RestoredAppLaunchOptions | undefined
  await updateAppLaunchOptions(appid, (current) => {
    if (!appLaunchOptionsIncludesSupportedDloCommand(current, info)) return
    restored = {
      originalLaunchOptions: profile.originalLaunchOptions,
      managedLaunchOptions: current,
    }
    return profile.originalLaunchOptions
  })
  return restored
}

export function applyProfileLaunchOptions(
  appid: number,
  profile: Profile,
  info: DloCommandInfo,
  autoManageByScope: Record<string, boolean>,
  restored?: RestoredAppLaunchOptions,
): Promise<void> {
  return updateAppLaunchOptions(appid, (current, isNonSteamApp) => {
    if (!launchOptionsLifecycle.active) return undefined
    // Reload resumes commands that were already applied, including manual
    // Apply with auto-management off. Do not replace edits made since unload.
    if (
      restored &&
      current === restored.originalLaunchOptions &&
      profile.originalLaunchOptions === restored.originalLaunchOptions
    )
      return restored.managedLaunchOptions
    if (profile.disableAutoManageLaunchOptions) return undefined
    if (!autoManageByScope[scopeId(isNonSteamApp)]) return undefined
    // Only recover the original value left by unload. Other edits still go
    // through the existing page-visit flow.
    return current === profile.originalLaunchOptions &&
      !appLaunchOptionsIncludesSupportedDloCommand(current, info)
      ? info.COMMAND
      : undefined
  })
}
