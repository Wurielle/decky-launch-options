import type {
  StoreAdapter,
  StoreAppSnapshot,
} from "launch-options-core/adapters"
import type { AppDetails } from "@decky/ui/dist/globals/steam-client/App"
import type { Profile } from "launch-options-core/shared"

const appLaunchOptionsUpdatedEventType = "dlo-app-launch-options-updated"

export const launchOptionsLifecycle = {
  active: true,
  writes: new Set<Promise<void>>(),
  retiredHandoffs: new Set<string>(),
}

export interface DloCommandInfo {
  COMMAND: string
  SHORT_SH_COMMAND_PATH: string
  FULL_SH_COMMAND_PATH: string
}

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

export function appLaunchOptionsIsDloCommand(
  appLaunchOptions: string,
  info?: { COMMAND: string },
): boolean {
  if (!info) return false

  const command = appLaunchOptions.trim()
  return command === info.COMMAND
}

// Keep quotes and escapes together while splitting shell operators, including
// "setup&&launcher" with no spaces. Keep a simple Bash array assignment
// together so its elements cannot be mistaken for an invocation.
function shellClauses(command: string): string[][] {
  const tokens = command.match(
    /#[^\n]*|[;&|\n]|[A-Za-z_]\w*=\((?:[^()"'\\;&|]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')*\)|(?:[^\s"'\\;&|]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+/g,
  )
  const clauses: string[][] = []
  let words: string[] = []
  for (const token of tokens ?? []) {
    // Only an unquoted # at the start of a word opens a comment. Keep
    // the newline as a separator so a following command is still visible.
    if (token.startsWith("#")) continue
    if (/^[;&|\n]$/.test(token)) {
      if (words.length) clauses.push(words)
      words = []
    } else {
      words.push(token.replace(/^(["'])(.*)\1$/s, "$2"))
    }
  }
  if (words.length) clauses.push(words)
  return clauses
}

// Follow known launch wrappers, but stop at data-only commands such as echo.
function inlineCommand(words: string[]) {
  let index = 0
  while (index < words.length) {
    const word = words[index]
    if (/^(?:exec|command|--)$|^[A-Za-z_]\w*=/.test(word)) {
      index++
      continue
    }
    if (/(?:^|\/)(?:gamemoderun|mangohud)$/.test(word)) {
      index++
      if (words[index] === "--dlsym") index++
      continue
    }
    if (/(?:^|\/)gamescope$/.test(word)) {
      const separator = words.indexOf("--", index + 1)
      if (separator < 0) break
      index = separator + 1
      continue
    }
    if (/(?:^|\/)nice$/.test(word)) {
      index++
      const flag = words[index]
      if (flag === "-n" || flag === "--adjustment") {
        if (!/^[+-]?\d+$/.test(words[index + 1])) break
        index += 2
      } else if (/^(?:-n|--adjustment=|-)[+-]?\d+$/.test(flag)) index++
      continue
    }
    if (/(?:^|\/)taskset$/.test(word)) {
      index++
      const list = words[index] === "-c" || words[index] === "--cpu-list"
      if (list) index++
      if (words[index] === "--") index++
      // Only the invocation form has a mask/list followed by a command.
      // Never skip -p/--pid, which operates on a running process.
      const operand = words[index]
      const valid = list
        ? operand
            ?.split(",")
            .every((cpu) => /^\d+(?:-\d+(?::\d+)?)?$/.test(cpu))
        : /^(?:0x)?[\da-f]+$/i.test(operand)
      if (!valid) break
      index++
      continue
    }
    if (/(?:^|\/)ionice$/.test(word)) {
      index++
      while (words[index]?.startsWith("-")) {
        const flag = words[index]
        if (flag === "-t" || flag === "--ignore") index++
        else if (/^(?:-[cn]|--class|--classdata)$/.test(flag)) {
          if (
            !/^(?:\d+|none|realtime|best-effort|idle)$/.test(words[index + 1])
          )
            break
          index += 2
        } else if (
          /^(?:-[cn]|--(?:class|classdata)=)(?:\d+|none|realtime|best-effort|idle)$/.test(
            flag,
          )
        )
          index++
        else break
      }
      continue
    }
    if (/(?:^|\/)time$/.test(word)) {
      index++
      while (words[index]?.startsWith("-")) {
        const flag = words[index]
        if (
          /^(?:-[apvq]+|--append|--portability|--quiet|--verbose)$/.test(flag)
        )
          index++
        else if (/^(?:-[fo]|--format|--output)$/.test(flag)) index += 2
        else if (/^(?:-[fo].+|--(?:format|output)=)/.test(flag)) index++
        else break
      }
      continue
    }
    if (!/(?:^|\/)env$/.test(word)) break
    index++
    while (words[index]?.startsWith("-")) {
      const flag = words[index++]
      if (flag === "--") break
      // env -S inserts words at this point, including the executable.
      // Treat the text as arguments only. Never execute it as a shell script.
      if (
        flag.startsWith("-S") ||
        flag === "--split-string" ||
        flag.startsWith("--split-string=")
      ) {
        const operand =
          flag === "-S" || flag === "--split-string"
            ? words[index++]
            : flag.replace(/^(?:-S|--split-string=)/, "")
        if (!operand) return []
        // GNU env splits arguments on whitespace. A semicolon in e.g.
        // WINEDLLOVERRIDES is literal, not the end of the launch clause.
        const args = operand
          .replace(/^(["'])(.*)\1$/s, "$2")
          .match(/(?:[^\s"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+/g)
          ?.map((arg) => arg.replace(/^(["'])(.*)\1$/s, "$2"))
        words = [...(args ?? []), ...words.slice(index)]
        index = 0
        continue
      }
      if (/^(?:-[uCa]|--unset|--chdir|--argv0)$/.test(flag)) index++
    }
  }
  return words.slice(index)
}

// Only inspect the command string of a shell invocation. In particular,
// --noprofile and -e may precede -c, and -o/-O consume a separate operand.
function shellScript(words: string[]) {
  if (!/(?:^|\/)(?:ba|da|z|k)?sh$/.test(words[0])) return
  for (let i = 1; i < words.length; i++) {
    const option = words[i]
    if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(option) && words[i + 1])
      // The first argument after the script is $0 and is excluded from "$@".
      return {
        script: words[i + 1],
        argv0: words[i + 2],
        args: words.slice(i + 3),
      }
    if (/^(?:[-+][oO]|--rcfile|--init-file)$/.test(option)) i++
    else if (!/^(?:--[\w-]+|[-+][a-zA-Z]+)$/.test(option)) break
  }
  return undefined
}

function classifyCommand(
  appLaunchOptions: string,
  info: DloCommandInfo,
): "managed" | "unmanaged" | "unknown" {
  const isLauncher = (word: string) =>
    !!word &&
    (word === info.SHORT_SH_COMMAND_PATH || word === info.FULL_SH_COMMAND_PATH)
  const launcherVariables = new Set<string>()
  // A shell may expand HOME or an assigned variable differently. This is
  // enough to veto capture, never sufficient to authorize a restoration.
  const mentionsLauncher = (word: string) => {
    // Shell groups can touch the executable and adjacent quoted segments
    // form one word, e.g. ("$HOME"/.dlo/run ...). Only veto capture here.
    const matches = (part: string) => {
      // Both the assigned value and a guard's fallback can supply the
      // executable. Never resolve a subscript or evaluate a shell expansion.
      while (part.startsWith("${")) {
        const parameter =
          /^\$\{([A-Za-z_]\w*)(?:\[[^\]]+\])?(\}$|:?[?=+-])/.exec(part)
        if (!parameter) break
        if (launcherVariables.has(parameter[1])) return true
        if (parameter[2] === "}" || !part.endsWith("}")) break
        part = part.slice(parameter[0].length, -1)
      }
      if (part.startsWith("$") && launcherVariables.has(part.slice(1)))
        return true
      const path = part
        .replace(/^\$(?:HOME|\{HOME\})(?=\/)/, "~")
        .replace(/\/(?:\.?\/)+/g, "/")
      // A script may have changed directory to HOME.
      return isLauncher(path) || isLauncher("~/" + path.replace(/^\.\//, ""))
    }
    return (
      word.split(/[\s"'();&|<>]+/).some(matches) ||
      word
        .replace(/["']/g, "")
        .split(/[\s();&|<>]+/)
        .some(matches)
    )
  }
  const printsOrTests = (word: string) =>
    /(?:^|\/)(?:echo|printf|test)$/.test(word)
  // A command substitution can run the launcher inside an echo or printf.
  function hasLauncherSubstitution(word: string) {
    for (const [, body] of word.matchAll(/\$\(([^()]*)\)/g)) {
      for (const clause of shellClauses(body)) {
        const command = inlineCommand(clause)
        if (!printsOrTests(command[0]) && command.some(mentionsLauncher))
          return true
      }
    }
    return false
  }
  const isDataCommand = (words: string[]) =>
    printsOrTests(words[0]) && !words.some(hasLauncherSubstitution)
  // An assignment alone is data. If a later clause invokes the variable,
  // we cannot safely capture it or assume what its expansion will be.
  function rememberAssignments(words: string[]) {
    for (const word of words) {
      const assignment = /^([A-Za-z_]\w*)=(.*)$/s.exec(word)
      if (assignment && mentionsLauncher(assignment[2]))
        launcherVariables.add(assignment[1])
    }
  }

  let uncertain = false
  const managed = shellClauses(appLaunchOptions).some((words) => {
    const game = words.indexOf("%command%")
    const beforeGame = game < 0 ? words : words.slice(0, game)
    let prefix = inlineCommand(beforeGame)
    if (!isDataCommand(prefix)) rememberAssignments(beforeGame)
    // Each forwarding shell consumes its script and $0. Follow only an
    // executable "$@" with unchanged arguments, never a printed argument.
    while (prefix.length) {
      if (isDataCommand(prefix)) return false
      if (game >= 0 && isLauncher(prefix[0])) return true
      const shell = shellScript(prefix)
      if (!shell) {
        if (prefix.some(mentionsLauncher)) uncertain = true
        return false
      }

      let forward = false
      let changedArgs = false
      let dataOnly = true
      for (const parts of shellClauses(shell.script)) {
        const command = inlineCommand(parts)
        if (isDataCommand(command)) continue
        rememberAssignments(parts)
        dataOnly = false
        if (command[0] === "shift" || command[0] === "set") changedArgs = true
        if (!changedArgs && /^(?:\$@|\$\{@\})$/.test(command[0])) {
          // "$@" can supply only the wrapper prefix. Never discard an
          // appended launcher and then save the script as its own original.
          const tail = command.slice(1)
          if (tail.some(mentionsLauncher)) {
            const placeholder = tail.indexOf("%command%")
            if (game < 0 && placeholder >= 0) {
              const expanded = inlineCommand([
                ...shell.args,
                ...tail.slice(0, placeholder),
              ])
              if (isLauncher(expanded[0])) return true
              if (isDataCommand(expanded)) continue
            }
            uncertain = true
            continue
          }
          forward = true
          continue
        }
        const launcher = command.findIndex(isLauncher)
        if (launcher < 0) {
          if (command.some(mentionsLauncher)) uncertain = true
          continue
        }
        const forwardsGame = command
          .slice(launcher + 1)
          .some(
            (arg) =>
              arg === "%command%" ||
              (game >= 0 && /^\$(?:[@*0-9]|\{(?:[@*]|\d+)\})$/.test(arg)),
          )
        if (launcher === 0 && forwardsGame) return true
        // A redirect may touch the placeholder, or a previous clause may
        // supply the game via positional arguments. The launcher is still
        // executable even if we cannot establish how the game is forwarded.
        if (launcher === 0 || game >= 0 || forwardsGame) uncertain = true
      }
      if (dataOnly) return false
      if (shell.argv0 && mentionsLauncher(shell.argv0)) uncertain = true
      if (!forward) {
        if (shell.args.some(mentionsLauncher)) uncertain = true
        return false
      }
      prefix = inlineCommand(shell.args)
    }
    return false
  })
  return managed ? "managed" : uncertain ? "unknown" : "unmanaged"
}

export function appLaunchOptionsIncludesSupportedDloCommand(
  appLaunchOptions: string,
  info: DloCommandInfo,
): boolean {
  return classifyCommand(appLaunchOptions, info) === "managed"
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
    setAppLaunchOptions(Number(appId), command)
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
  ) {
    const profileKey = this.toProfileKey(appId)
    if (!isSteamProfileKey(profileKey)) return false
    let attempted = false
    const confirmed = await updateAppLaunchOptions(
      Number(appId),
      (current, shortcut) => {
        if (
          !launchOptionsLifecycle.active ||
          scopeId(shortcut) !== expectedScopeId ||
          current !== expected ||
          !isEligible()
        )
          return
        attempted = true
        return command
      },
      onIssued,
    )
    if (confirmed) launchOptionsLifecycle.retiredHandoffs.add(profileKey)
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
      if (!active || current !== publication || shortcut === undefined) return
      if (!metadata) {
        // A later successful info query must also refresh an idle app page.
        stopWaitingForInfo = this.backend.onInfoReady?.(() => {
          if (active && current === publication)
            void publish(command, loading, fallback)
        })
      }
      const isAuthoritative = typeof command === "string"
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
      if (detail.appid >>> 0 !== Number(appId) >>> 0) return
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
          if (!active || version !== generation) return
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
              if (!active || current !== latestShortcutRead) return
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
      if (
        !active ||
        !provisional ||
        id !== profileKey ||
        !launchOptionsLifecycle.active
      )
        return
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
  appid: number,
  update: (current: string, isNonSteamApp: boolean) => string | undefined,
  onIssued?: () => void,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let registration: { unregister(): void } | undefined
    let finished = false
    let expected: string | undefined
    let expectedShortcut: boolean | undefined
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
              if (current === expected && isNonSteamApp === expectedShortcut)
                finish(true)
              return
            }
            if (typeof current === "string") {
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
                setAppLaunchOptions(appid, next)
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
  pendingOriginal?: string,
): Promise<RestoredAppLaunchOptions | undefined> {
  if (!info) return
  let restored: RestoredAppLaunchOptions | undefined
  await updateAppLaunchOptions(appid, (current, shortcut) => {
    if (!appLaunchOptionsIncludesSupportedDloCommand(current, info)) return
    restored = {
      originalLaunchOptions: profile.originalLaunchOptions,
      managedLaunchOptions: current,
      autoManageScopeId: scopeId(shortcut),
      pendingOriginalLaunchOptions: pendingOriginal,
    }
    return profile.originalLaunchOptions
  })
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
  appid: number,
  getProfile: Profile | (() => Profile | undefined),
  info: DloCommandInfo,
  getScopes: Record<string, boolean> | (() => Record<string, boolean>),
  restored?: RestoredAppLaunchOptions,
  refreshObservers?: (appId: string) => void,
): Promise<boolean> {
  let issued = false
  const confirmed = await updateAppLaunchOptions(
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
