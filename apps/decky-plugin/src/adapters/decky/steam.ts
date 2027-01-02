import {
  appLaunchOptionsIsDloCommand,
  appLaunchOptionsIncludesSupportedDloCommand,
  classifyCommand,
  type DloCommandInfo,
} from "launch-options-core/dlo-command"
export {
  appLaunchOptionsIsDloCommand,
  appLaunchOptionsIncludesSupportedDloCommand,
  type DloCommandInfo,
}
import type {
  StoreAdapter,
  StoreAppSnapshot,
} from "launch-options-core/adapters"
import type { AppDetails } from "@decky/ui/dist/globals/steam-client/App"
import type { Profile } from "launch-options-core/shared"

const appLaunchOptionsUpdatedEventType = "dlo-app-launch-options-updated"

export function createLaunchOptionsLifecycle(isCurrent = () => true) {
  return {
    active: true,
    isCurrent,
    writes: new Set<Promise<void>>(),
    retiredHandoffs: new Set<string>(),
  }
}
type LaunchOptionsLifecycle = ReturnType<typeof createLaunchOptionsLifecycle>

export interface RestoredAppLaunchOptions {
  originalLaunchOptions: string
  managedLaunchOptions: string
  pendingOriginalLaunchOptions?: string
  autoManageScopeId?: string
  automaticRecovery?: boolean
}

type AppLaunchOptionsUpdatedEvent = CustomEvent<{
  appid: number
  launchOptions: string
}>

function setAppLaunchOptions(
  launchOptionsLifecycle: LaunchOptionsLifecycle,
  appid: number,
  launchOptions: string,
) {
  if (!launchOptionsLifecycle.isCurrent())
    throw new Error("Library changed. Reload before editing.")
  SteamClient.Apps.SetAppLaunchOptions(appid, launchOptions)
  window.dispatchEvent(
    new CustomEvent(appLaunchOptionsUpdatedEventType, {
      detail: { appid, launchOptions },
    }),
  )
}

interface SteamBackend {
  getInfo(): Promise<DloCommandInfo>
  onInfoReady?(listener: () => void): () => void
  isLauncherReady(): Promise<boolean>
  readShortcut(appId: string): Promise<string | null>
}

const scopeId = (shortcut: boolean) => (shortcut ? "steam-non-steam" : "steam")

// Stored keys are opaque. Only canonical Steam IDs own fields in Steam.
export function isSteamProfileKey(key: string) {
  return /^[1-9]\d*$/.test(key) && Number(key) <= 0xffffffff
}

export class SteamDeckyStoreAdapter implements StoreAdapter {
  private readonly refreshListeners = new Set<(appId: string) => void>()
  readonly id = "steam"
  readonly label = "Steam"
  readonly capabilities = {
    autoManage: true,
    applyOnEnable: true,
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

  readonly lifecycle: LaunchOptionsLifecycle

  constructor(backend: SteamBackend, isCurrent?: () => boolean) {
    this.lifecycle = createLaunchOptionsLifecycle(isCurrent)
    this.backend = backend
  }

  toProfileKey(appId: string) {
    // Digit strings supplied by routes and the public API name the same app.
    return /^\d+$/.test(appId) ? appId.replace(/^0+(?=\d)/, "") : appId
  }

  async isLauncherReady() {
    return this.backend.isLauncherReady()
  }

  async getManagedCommand() {
    return (await this.backend.getInfo()).COMMAND || null
  }

  async writeAppCommand(appId: string, command: string) {
    if (!this.lifecycle.active)
      throw new Error("Decky Launch Options is unloading")
    setAppLaunchOptions(this.lifecycle, Number(appId), command)
  }

  refreshObservers = (appId: string) => {
    for (const refresh of this.refreshListeners) refresh(appId)
  }

  // Recheck the live field after the asynchronous settings save. Compare
  // and write in the same Steam callback so an intervening edit wins.
  async writeAppCommandIfCurrent(
    appId: string,
    expected: string,
    command: string,
    isEligible: () => boolean,
    expectedScopeId: string,
    onIssued?: () => void,
    verifyBeforeWrite?: () => Promise<boolean>,
  ) {
    const profileKey = this.toProfileKey(appId)
    if (!isSteamProfileKey(profileKey)) return false
    let attempted = false
    const confirmed = await updateAppLaunchOptions(
      this.lifecycle,
      Number(appId),
      (current, shortcut) => {
        if (
          !this.lifecycle.active ||
          scopeId(shortcut) !== expectedScopeId ||
          current !== expected ||
          !isEligible()
        )
          return
        attempted = true
        return command
      },
      onIssued,
      verifyBeforeWrite &&
        ((current, shortcut) =>
          current === expected &&
          scopeId(shortcut) === expectedScopeId &&
          isEligible() &&
          verifyBeforeWrite()),
    )
    if (confirmed) this.lifecycle.retiredHandoffs.add(profileKey)
    if (attempted && command !== expected) this.refreshObservers(profileKey)
    return attempted && !confirmed ? ("unconfirmed" as const) : confirmed
  }

  subscribeApp(
    appId: string,
    onSnapshot: (snapshot: StoreAppSnapshot) => void,
  ) {
    const profileKey = this.toProfileKey(appId)
    if (!isSteamProfileKey(profileKey)) throw new Error("Invalid Steam app ID")
    let active = true
    const subscribed = () => active && this.lifecycle.active
    let revision = 0
    let publication = 0
    let shortcut: boolean | undefined
    let shortcutVerified = false
    let latestShortcutRead = 0
    let lastLiveCommand: string | undefined
    let provisional: { previous?: string; shortcut?: boolean } | undefined
    let stopWaitingForInfo: (() => void) | undefined

    const publish = async (
      command: string | undefined,
      loading = false,
      fallback = "",
    ) => {
      // Loading and completed snapshots share a details revision. Only the
      // latest publication may resume after an info retry.
      const current = ++publication
      stopWaitingForInfo?.()
      const metadata = await this.backend.getInfo().catch(() => undefined)
      if (!subscribed() || current !== publication || shortcut === undefined)
        return
      if (!metadata) {
        // A later successful info query must also refresh an idle app page.
        stopWaitingForInfo = this.backend.onInfoReady?.(() => {
          if (subscribed() && current === publication)
            void publish(command, loading, fallback)
        })
      }
      const isAuthoritative =
        typeof command === "string" && this.lifecycle.isCurrent()
      const currentCommand = command ?? fallback
      onSnapshot({
        appId,
        profileKey,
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
            : classifyCommand(currentCommand, metadata),
      })
    }

    const onWrite = (event: Event) => {
      const { detail } = event as AppLaunchOptionsUpdatedEvent
      if (!subscribed() || detail.appid >>> 0 !== Number(appId) >>> 0) return
      // Only Steam can confirm the write. Never authorize an automatic
      // replacement using an optimistic UI notification.
      if (lastLiveCommand === detail.launchOptions) return
      provisional = { previous: lastLiveCommand, shortcut }
      revision++
      void publish(undefined, false, detail.launchOptions)
    }
    let generation = 0
    const subscribe = (version: number) =>
      SteamClient.Apps.RegisterForAppDetails(
        Number(appId),
        (details: AppDetails) => {
          if (!subscribed() || version !== generation) return
          const current = ++revision
          shortcut = typeof details.strShortcutExe !== "undefined"
          lastLiveCommand = shortcut
            ? details.strShortcutLaunchOptions
            : details.strLaunchOptions
          // A repeated pre-write field may precede a silent landing. Keep
          // refresh eligibility until a distinct, newer live reply arrives.
          if (
            provisional &&
            typeof lastLiveCommand === "string" &&
            (lastLiveCommand !== provisional.previous ||
              shortcut !== provisional.shortcut)
          )
            provisional = undefined
          // The file can lag Steam edits. Show it as a fallback, but only
          // authorize changes when the live field can be compared at write time.
          if (
            !shortcut ||
            (shortcutVerified && typeof lastLiveCommand === "string")
          ) {
            void publish(lastLiveCommand)
            return
          }
          // A second callback alone does not establish that the shortcut is
          // readable. Use the same eligibility check as a fresh subscription.
          if (current === 1 || typeof lastLiveCommand !== "string")
            void publish(undefined, true)
          latestShortcutRead = current
          void this.backend
            .readShortcut(profileKey)
            .catch(() => null)
            .then((command) => {
              if (!subscribed() || current !== latestShortcutRead) return
              shortcutVerified = command !== null
              // A local write can supersede the text while this read still
              // establishes that the shortcut exists in the file.
              if (current !== revision) return
              void publish(
                shortcutVerified ? lastLiveCommand : undefined,
                false,
                lastLiveCommand ?? command ?? details.strLaunchOptions,
              )
            })
        },
      )
    let registration = subscribe(generation)
    // Steam may acknowledge only the setter registration. Re-read observers
    // still displaying our optimistic event, leaving newer live replies alone.
    const refresh = (id: string) => {
      if (!subscribed() || !provisional || id !== profileKey) return
      let next: typeof registration
      try {
        next = subscribe(++generation)
      } catch {
        // Keep listening if Steam cannot refresh right now.
        generation--
        return
      }
      registration.unregister()
      registration = next
    }
    this.refreshListeners.add(refresh)
    window.addEventListener(appLaunchOptionsUpdatedEventType, onWrite)
    return () => {
      active = false
      this.refreshListeners.delete(refresh)
      stopWaitingForInfo?.()
      window.removeEventListener(appLaunchOptionsUpdatedEventType, onWrite)
      registration.unregister()
    }
  }
}

// Use Steam's live shortcut field here: the backend may already have stopped
// when Decky dismounts the frontend, and shortcuts.vdf may not be flushed yet.
function updateAppLaunchOptions(
  launchOptionsLifecycle: LaunchOptionsLifecycle,
  appid: number,
  update: (current: string, isNonSteamApp: boolean) => string | undefined,
  onIssued?: () => void,
  verify?: (current: string, shortcut: boolean) => false | Promise<boolean>,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let registration: { unregister(): void } | undefined
    let finished = false
    let expected: string | undefined
    let expectedShortcut: boolean | undefined
    let checking: { current: string; shortcut: boolean } | undefined
    let endWrite: (() => void) | undefined
    const finish = (confirmed = false) => {
      finished = true
      clearTimeout(timeout)
      endWrite?.()
      // RegisterForAppDetails can also deliver a cached result synchronously.
      queueMicrotask(() => registration?.unregister())
      resolve(confirmed)
    }
    let timeout = setTimeout(() => finish(), 5000)
    try {
      registration = SteamClient.Apps.RegisterForAppDetails(
        appid,
        async (details: AppDetails) => {
          if (finished) return
          try {
            if (!launchOptionsLifecycle.isCurrent()) return finish()
            const isNonSteamApp = typeof details.strShortcutExe !== "undefined"
            const current = isNonSteamApp
              ? details.strShortcutLaunchOptions
              : details.strLaunchOptions
            // The setter returns before Steam publishes the change. Keep the
            // subscription until it does, so startup cannot read the old value.
            if (expected !== undefined) {
              if (current === expected && isNonSteamApp === expectedShortcut)
                finish(true)
              return
            }
            // Legacy upgrade only. A delayed registration can outlive the
            // confirmed account or profile. Keep listening while we check
            // them again, and veto any intervening edit, even if undone.
            if (checking) {
              if (
                current !== checking.current ||
                isNonSteamApp !== checking.shortcut
              )
                finish()
              return
            }
            if (typeof current === "string") {
              if (verify) {
                checking = { current, shortcut: isNonSteamApp }
                const valid = await verify(current, isNonSteamApp)
                if (finished) return
                if (!valid || !launchOptionsLifecycle.isCurrent())
                  return finish()
              }
              const next = update(current, isNonSteamApp)
              if (next === current) return finish(true)
              if (next !== undefined) {
                expected = next
                expectedShortcut = isNonSteamApp
                // Reading cached details and acknowledging the setter have
                // independent deadlines, including during dismount.
                clearTimeout(timeout)
                timeout = setTimeout(() => finish(), 5000)
                // Track only setters already issued to Steam, including
                // manual and automatic Apply, Revert and startup recovery.
                const pending = new Promise<void>((complete) => {
                  endWrite = () => {
                    launchOptionsLifecycle.writes.delete(pending)
                    complete()
                  }
                })
                launchOptionsLifecycle.writes.add(pending)
                setAppLaunchOptions(launchOptionsLifecycle, appid, next)
                onIssued?.()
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
  launchOptionsLifecycle: LaunchOptionsLifecycle,
  appid: number,
): Promise<string | undefined> {
  let launchOptions: string | undefined
  await updateAppLaunchOptions(launchOptionsLifecycle, appid, (current) => {
    launchOptions = current
    return undefined
  })
  return launchOptions
}

export async function restoreAppLaunchOptions(
  launchOptionsLifecycle: LaunchOptionsLifecycle,
  appid: number,
  profile: Profile,
  info?: DloCommandInfo,
  pendingOriginal?: string,
): Promise<RestoredAppLaunchOptions | undefined> {
  if (!info) return
  let restored: RestoredAppLaunchOptions | undefined
  await updateAppLaunchOptions(
    launchOptionsLifecycle,
    appid,
    (current, shortcut) => {
      if (!appLaunchOptionsIncludesSupportedDloCommand(current, info)) return
      restored = {
        originalLaunchOptions: profile.originalLaunchOptions,
        managedLaunchOptions: current,
        autoManageScopeId: scopeId(shortcut),
        pendingOriginalLaunchOptions: pendingOriginal,
      }
      return profile.originalLaunchOptions
    },
  )
  return restored
}

// Only an actual host write, never a later unsent editor draft, can account
// for a different original on the next load. An ordinary rejected save leaves
// the confirmed original unchanged. Null means the restored field is still
// ours but there is a conflict, so don't capture it as new user input.
export function resumeRestoration(
  restored: RestoredAppLaunchOptions,
  current: string,
  scope: string,
  profile: Profile | undefined,
  info?: DloCommandInfo,
  explicit = false,
) {
  if (current !== restored.originalLaunchOptions) return undefined
  if (
    !profile ||
    (restored.autoManageScopeId && scope !== restored.autoManageScopeId) ||
    // A fresh manual Apply may resolve an Original conflict without
    // recapturing the old field. Scope and launcher checks still apply.
    (!explicit &&
      profile.originalLaunchOptions !== current &&
      profile.originalLaunchOptions !==
        restored.pendingOriginalLaunchOptions) ||
    !info ||
    !appLaunchOptionsIncludesSupportedDloCommand(
      restored.managedLaunchOptions,
      info,
    )
  )
    return null
  return restored.managedLaunchOptions
}

export async function applyProfileLaunchOptions(
  launchOptionsLifecycle: LaunchOptionsLifecycle,
  appid: number,
  getProfile: Profile | (() => Profile | undefined),
  info: DloCommandInfo,
  getScopes: Record<string, boolean> | (() => Record<string, boolean>),
  restored?: RestoredAppLaunchOptions,
  refreshObservers?: (appId: string) => void,
): Promise<boolean> {
  let issued = false
  const confirmed = await updateAppLaunchOptions(
    launchOptionsLifecycle,
    appid,
    (current, isNonSteamApp) => {
      if (!launchOptionsLifecycle.active) return undefined
      const profile =
        typeof getProfile === "function" ? getProfile() : getProfile
      if (!profile) return undefined
      // A manual installation removed at unload resumes even when opted out.
      // Missing-launcher recovery had already left the app unmanaged, so it
      // must pass the current automatic management checks before resuming.
      const scopes = typeof getScopes === "function" ? getScopes() : getScopes
      const automatic =
        !profile.disableAutoManageLaunchOptions &&
        scopes[scopeId(isNonSteamApp)]
      if (restored) {
        // Skipping automatic recovery is not consumption. A later manual
        // Apply or opt-in still needs to recognize the field we restored.
        if (restored.automaticRecovery && !automatic)
          return restored.originalLaunchOptions === current &&
            (!restored.autoManageScopeId ||
              restored.autoManageScopeId === scopeId(isNonSteamApp))
            ? undefined
            : current
        const resume = resumeRestoration(
          restored,
          current,
          scopeId(isNonSteamApp),
          profile,
          info,
        )
        if (resume !== undefined) return resume ?? undefined
      }
      // Confirm an observed opt-out or external edit without issuing a setter.
      // A timeout instead leaves the previous handoff available on next reload.
      if (!automatic) return current
      // Only recover the original value left by unload. Other edits still go
      // through the existing page-visit flow.
      return current === profile.originalLaunchOptions &&
        classifyCommand(current, info) === "unmanaged"
        ? info.COMMAND
        : current
    },
    () => {
      issued = true
    },
  )
  if (issued) refreshObservers?.(String(appid))
  return confirmed
}
