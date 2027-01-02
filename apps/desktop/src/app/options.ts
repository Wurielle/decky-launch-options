import type { Settings } from "launch-options-core/shared"
import {
  effectiveLaunchOptionCommand,
  resolveLaunchOptions,
  visibleLaunchOptions,
} from "launch-options-core/utils"

// Keep the source spelling for display, direct writes and legacy checks. Only
// double quotes group arguments. Backslashes escape a quote in odd runs,
// never a space or apostrophe in a path.
export function windowsTokens(value: string) {
  const tokens: string[] = []
  let start = 0
  let quoted = false
  let slashes = 0
  for (let i = 0; i < value.length; i++) {
    const char = value[i]
    if (char === '"' && slashes % 2 === 0) quoted = !quoted
    slashes = char === "\\" ? slashes + 1 : 0
    if (!quoted && /\s/.test(char)) {
      if (i > start) tokens.push(value.slice(start, i))
      start = i + 1
    }
  }
  if (start < value.length) tokens.push(value.slice(start))
  return tokens
}

const windowsPlaceholder = (token: string) =>
  token === "%command%" || token === '"%command%"'

// In our Windows shortcut test, Steam appended the executable as an extra
// argument for a leading %command%. Strip standalone markers from the final
// composition only, so Original, backups and Revert keep their exact text.
function shortcutArguments(command: string) {
  if (!command.includes("%command%")) return command
  const tokens = windowsTokens(command)
  const args = tokens.filter((token) => !windowsPlaceholder(token))
  return args.length === tokens.length ? command : args.join(" ")
}

function parse(value: string, windows: boolean, shortcutArgs = false) {
  const tokens: string[] = windows
    ? windowsTokens(value)
    : (value.match(/(?:[^\s"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*'|["'\\])+/g) ??
      [])
  // run.py keeps the entire shortcut Original as arguments, including
  // positional values and Flatpak file-forwarding markers.
  const marker = shortcutArgs
    ? -1
    : windows
      ? tokens.findIndex(windowsPlaceholder)
      : tokens.indexOf("%command%")
  let boundary = shortcutArgs ? 0 : marker
  if (boundary < 0) boundary = tokens.findIndex((token) => /^[-+]/.test(token))
  if (boundary < 0) boundary = tokens.length

  const prefix: string[] = []
  const variables = new Map<string, string>()
  const before = tokens.slice(0, boundary)
  const chain = before.lastIndexOf("&&") + 1
  for (let i = chain; i < before.length; i++) {
    const token = before[i]
    const assignment = (
      windows ? /^([A-Za-z_][\w.-]*)=(.*)$/ : /^([A-Za-z_][A-Za-z_0-9]*)=(.*)$/
    ).exec(token)
    if (assignment && before[i - 1] !== "-c")
      variables.set(
        windows ? assignment[1].toUpperCase() : assignment[1],
        assignment[2],
      )
    else prefix.push(token)
  }
  return {
    pre: before.slice(0, chain),
    variables,
    prefix,
    explicit: marker >= 0,
    suffix: tokens.slice(marker >= 0 ? marker + 1 : boundary),
  }
}

export function steamCommand(
  settings: Settings,
  appId: string,
  windows = false,
) {
  const command = compose(settings, appId, windows)
  return windows && Number(appId) >= 0x80000000
    ? shortcutArguments(command)
    : command
}

// Recognize pre-upgrade writes too. Treating one as a new Original would
// duplicate its arguments on the next managed edit.
export function matchesWindowsDirectCommand(
  settings: Settings,
  appId: string,
  current: string,
) {
  const command = compose(settings, appId, true)
  return (
    command === current ||
    (Number(appId) >= 0x80000000 && shortcutArguments(command) === current)
  )
}

function compose(settings: Settings, appId: string, windows: boolean) {
  const profile = settings.profiles[appId]
  const original = profile?.originalLaunchOptions ?? ""
  const { checkedIds, activeOptions } = resolveLaunchOptions(
    visibleLaunchOptions(settings),
    profile,
  )
  const enabled = activeOptions.map((option) => ({
    ...parse(
      effectiveLaunchOptionCommand(option, checkedIds.has(option.id)),
      windows,
    ),
    priority: option.priority,
  }))
  const override =
    profile?.overrideCommandEnabled && profile.overrideCommand?.trim()
  if (!enabled.length && !override) return original

  // Match run.py. Higher-priority variables win, while higher-priority
  // wrappers go first. Both sorts retain definition order for ties.
  const base = parse(original, windows, Number(appId) >= 0x80000000)
  // run.py indexes trimmed names in definition order, so the last rule wins.
  const delimiters = new Map(
    settings.environmentVariableMerges.map(({ name, delimiter }) => [
      windows ? String(name).trim().toUpperCase() : String(name).trim(),
      delimiter,
    ]),
  )
  const variables = new Map<string, string>()
  for (const part of [
    base,
    ...enabled.sort((a, b) => a.priority - b.priority),
  ]) {
    for (const [name, value] of part.variables) {
      const delimiter = delimiters.get(name)
      const before = variables.get(name)
      variables.set(
        name,
        delimiter !== undefined && before !== undefined
          ? before + delimiter + value
          : value,
      )
    }
  }
  const parts = [base, ...enabled.sort((a, b) => b.priority - a.priority)]
  const args: string[] = [],
    tail: string[] = []
  let separated = false
  for (const { suffix } of parts) {
    const split = suffix.indexOf("--")
    if (split < 0) args.push(...suffix)
    else {
      separated = true
      args.push(...suffix.slice(0, split))
      tail.push(...suffix.slice(split + 1))
    }
  }
  const env = [...variables].map(([name, value]) => name + "=" + value)
  const launch =
    env.length ||
    parts.some((part) => part.explicit || part.prefix.length || part.pre.length)
  return [
    ...parts.flatMap((part) => part.pre),
    ...env,
    ...parts.flatMap((part) => part.prefix),
    ...(override ? [override] : launch ? ["%command%"] : []),
    ...args,
    ...(separated ? ["--"] : []),
    ...tail,
  ].join(" ")
}
