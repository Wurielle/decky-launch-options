import type { Settings } from "launch-options-core/shared"
import {
  effectiveLaunchOptionCommand,
  resolveLaunchOptions,
} from "launch-options-core/utils"

// Steam accepts one command string. Keep quoting, escaped characters and
// Windows paths intact when splitting the wrappers from the app arguments.
function parse(value: string, shortcutArgs = false) {
  const tokens: string[] =
    value.match(/(?:[^\s"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*'|["'\\])+/g) ?? []
  // run.py keeps the entire shortcut Original as arguments, including
  // positional values and Flatpak file-forwarding markers.
  const marker = shortcutArgs ? -1 : tokens.indexOf("%command%")
  let boundary = shortcutArgs ? 0 : marker
  if (boundary < 0) boundary = tokens.findIndex((token) => /^[-+]/.test(token))
  if (boundary < 0) boundary = tokens.length

  const prefix: string[] = []
  const variables = new Map<string, string>()
  const before = tokens.slice(0, boundary)
  const chain = before.lastIndexOf("&&") + 1
  for (let i = chain; i < before.length; i++) {
    const token = before[i]
    const assignment = /^([A-Za-z_][A-Za-z_0-9]*)=(.*)$/.exec(token)
    if (assignment && before[i - 1] !== "-c")
      variables.set(assignment[1], assignment[2])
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

export function steamCommand(settings: Settings, appId: string) {
  const profile = settings.profiles[appId]
  const original = profile?.originalLaunchOptions ?? ""
  const { checkedIds, activeOptions } = resolveLaunchOptions(
    settings.launchOptions,
    profile,
  )
  const enabled = activeOptions.map((option) => ({
    ...parse(effectiveLaunchOptionCommand(option, checkedIds.has(option.id))),
    priority: option.priority,
  }))
  const override =
    profile?.overrideCommandEnabled && profile.overrideCommand?.trim()
  if (!enabled.length && !override) return original

  // Match run.py. Higher-priority variables win, while higher-priority
  // wrappers go first. Both sorts retain definition order for ties.
  const base = parse(original, Number(appId) >= 0x80000000)
  // run.py indexes trimmed names in definition order, so the last rule wins.
  const delimiters = new Map(
    settings.environmentVariableMerges.map(({ name, delimiter }) => [
      String(name).trim(),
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
