import { get_info } from "./api"
import type { PluginServices } from "./stores"
import { isSteamProfileKey } from "./adapters/decky"
import type { StoreAppSnapshot } from "launch-options-core/adapters"

const bare = "~/.dlo/run %command%"
type Candidate = { original: string; command: string }
type Handoff = NonNullable<Window["dloLaunchOptionsRestored"]>

// v1.18/19 returned exactly two strings per app in a window-local Promise.
// Snapshot own data properties only. A damaged entry vetoes automatic Apply
// for its app, but cannot supply a command or poison the next reload.
async function readLegacy(incoming: Handoff) {
  let timer: ReturnType<typeof setTimeout>
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), 15000)
  })
  try {
    const records = await Promise.race([
      Promise.prototype.then.call(incoming, (value) => value),
      deadline,
    ])
    if (!records || typeof records !== "object" || Array.isArray(records))
      return
    const entries = new Map<string, Candidate | null>()
    for (const id of Object.keys(records)) {
      if (!isSteamProfileKey(id)) continue
      entries.set(id, null)
      const record = Object.getOwnPropertyDescriptor(records, id)?.value
      if (
        !record ||
        typeof record !== "object" ||
        Reflect.ownKeys(record).length !== 2
      )
        continue
      const original = Object.getOwnPropertyDescriptor(
        record,
        "originalLaunchOptions",
      )?.value
      const command = Object.getOwnPropertyDescriptor(
        record,
        "managedLaunchOptions",
      )?.value
      if (typeof original === "string" && typeof command === "string")
        entries.set(id, { original, command })
    }
    return entries
  } finally {
    clearTimeout(timer!)
  }
}

// A launcher reference somewhere in an arbitrary shell script is insufficient.
// Accept only simple invocations with literal arguments. Never evaluate text.
function supported(command: string, fullPath: string) {
  if (!/^[\p{L}\p{M}\p{N}_~./%+:=,@ '"-]+$/u.test(command)) return false
  const words = command.trim().split(/ +/)
  let i = 0
  while (words[i] === "mangohud" || words[i] === "gamemoderun") {
    if (words[i++] === "mangohud" && words[i] === "--dlsym") i++
  }
  if (words[i] === "gamescope" && words[i + 1] === "--") i += 2
  const suffix = words.slice(i + 2).join(" ")
  return (
    (words[i] === "~/.dlo/run" ||
      (words[i] === fullPath &&
        fullPath.startsWith("/") &&
        fullPath.endsWith("/.dlo/run"))) &&
    words[i + 1] === "%command%" &&
    !/%|\.dlo\/run/.test(suffix) &&
    /^(?:[^'"]|"[^"]*"|'[^']*')*$/.test(suffix)
  )
}

export function legacyRecovery({
  platform,
  settings,
  store,
  sync,
  lifecycle,
  preferences,
}: PluginServices) {
  const incoming = window.dloLaunchOptionsRestored
  if (!incoming || window.dloRestorationAccount !== undefined) return

  // The old plugin supplied no owner. Assume one user only for this live
  // upgrade, never after a sign-in, observed switch or another dismount.
  const account = platform.account
  const currentUser = () =>
    !!account &&
    platform.account === account &&
    lifecycle.active &&
    lifecycle.isCurrent() &&
    window.dloLaunchOptionsRestored === incoming &&
    window.dloRestorationAccount === undefined &&
    window.App?.m_CurrentUser?.strSteamID ===
      String(76561197960265728n + BigInt(account)) &&
    !(window as Window & { dloSteamUser?: { revision: number } }).dloSteamUser
      ?.revision
  const signedIn = currentUser()
  let candidates: Awaited<ReturnType<typeof readLegacy>>
  const ready = readLegacy(incoming).then(
    (entries) => {
      candidates = entries
    },
    () => {},
  )

  // Coalesce profiles reaching the same verification step together. A late
  // Steam reply starts fresh checks instead of reusing an earlier snapshot.
  function together<T>(read: () => Promise<T>) {
    let batch: Promise<T> | undefined
    return () =>
      (batch ??= Promise.resolve().then(() => {
        batch = undefined
        return read()
      }))
  }
  const launcherReady = together(() => sync.isLauncherReady())
  const freshSettings = together(async () => {
    if (
      !currentUser() ||
      (await get_info()).ACTIVE_USER !== account ||
      !currentUser()
    )
      return
    return platform.loadSettings()
  })

  async function recover(id: string) {
    const entry = candidates?.get(id)
    const info = platform.cachedInfo
    if (
      !entry ||
      !signedIn ||
      !currentUser() ||
      info?.ACTIVE_USER !== account ||
      !info ||
      info.COMMAND !== bare ||
      !supported(entry.command, info.FULL_SH_COMMAND_PATH)
    )
      return
    const { command, original } = entry
    let scope: string | undefined
    let expired = false
    const automatic = () =>
      !!scope &&
      !!preferences.state.autoManageByScope[scope] &&
      !settings.persisted()?.profiles[id]?.disableAutoManageLaunchOptions
    const eligible = () => {
      const persisted = settings.persisted()?.profiles[id]
      const visible = settings.store.state.profiles[id]
      return (
        !expired &&
        currentUser() &&
        !lifecycle.retiredHandoffs.has(id) &&
        !settings.isWritePending?.() &&
        !settings.hasOriginalConflict?.(id) &&
        persisted?.originalLaunchOptions === original &&
        visible?.originalLaunchOptions === original &&
        persisted.disableAutoManageLaunchOptions ===
          visible.disableAutoManageLaunchOptions
      )
    }
    if (!eligible()) return

    // Keep observing while the asynchronous account and shortcut checks run.
    // A changed scope, interim edit or missing field permanently ends this try.
    let stop: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout>
    const stopped = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), 5000)
    })
    const observe = (app: StoreAppSnapshot) => {
      scope ??= app.autoManageScopeId
      if (app.status === "loading") return false
      if (
        app.appId !== id ||
        app.profileKey !== id ||
        !app.isAuthoritative ||
        app.status !== "unmanaged" ||
        app.currentCommand !== original ||
        app.autoManageScopeId !== scope ||
        (scope !== "steam" && scope !== "steam-non-steam")
      )
        expired = true
      return true
    }
    const unsubscribe = settings.store.subscribe(() => {
      if (!eligible()) expired = true
    })
    async function verify() {
      await new Promise<void>((resolve) => {
        stop = store.subscribeApp(id, (app) => {
          if (observe(app)) resolve()
        })
      })
      return verifyAccount()
    }
    async function verifyAccount() {
      if (!eligible() || !(await launcherReady()) || !eligible()) return false
      if (scope === "steam-non-steam") {
        // Steam can leave the pre-unload wrapper on disk until exit.
        const disk = await platform.readShortcut(id)
        if (disk !== original && disk !== command) return false
      }
      if (!eligible()) return false
      const fresh = await freshSettings()
      const profile = fresh?.profiles?.[id]
      return (
        profile?.originalLaunchOptions === original &&
        (command !== bare ||
          !!profile.disableAutoManageLaunchOptions ===
            !!settings.persisted()?.profiles[id]
              ?.disableAutoManageLaunchOptions) &&
        eligible()
      )
    }
    try {
      if (!(await Promise.race([verify(), stopped])) || !scope || !eligible())
        return
      clearTimeout(timer!)
      if (command === bare && !automatic()) {
        // A verified bare field needs no custom recovery. Leave a future
        // opt-in free to install the ordinary launcher.
        candidates?.delete(id)
        return
      }
      // The adapter compares scope and live field again inside Steam's
      // callback, immediately before issuing the setter.
      await store.writeAppCommandIfCurrent(
        id,
        original,
        command,
        () => eligible() && (command !== bare || automatic()),
        scope,
        undefined,
        verifyAccount,
      )
    } finally {
      expired = true
      clearTimeout(timer!)
      stop?.()
      unsubscribe()
    }
  }
  return {
    ready,
    get failed() {
      return !candidates
    },
    has: (id: string) => !!candidates?.has(id),
    recover,
  }
}
