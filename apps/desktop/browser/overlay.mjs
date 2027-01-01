import { randomUUID } from "node:crypto"
import { isDeepStrictEqual as equal } from "node:util"

// Keep edited records (including deletions) while refreshing untouched records.
// An option and a profile are each one record, identified by their stable IDs.
function mergeRecords(base, edit, fresh) {
  const result = new Map(fresh)
  for (const [id] of base) if (!edit.has(id)) result.delete(id)
  for (const [id, value] of edit)
    if (!equal(base.get(id), value)) result.set(id, value)
  return result
}

export function refreshSettings(previous, edited, incoming) {
  if (previous === incoming) return edited
  const [base, edit, fresh] = [previous, edited, incoming].map((s) =>
    JSON.parse(s ?? "{}"),
  )
  const profiles = (s) => new Map(Object.entries(s.profiles ?? {}))
  const result = {
    ...fresh,
    profiles: Object.fromEntries(
      mergeRecords(profiles(base), profiles(edit), profiles(fresh)),
    ),
  }
  for (const key of ["launchOptions", "environmentVariableMerges"]) {
    if (equal(base[key], edit[key])) continue
    const records = (s) => new Map((s[key] ?? []).map((row) => [row.id, row]))
    const before = records(base)
    const after = records(edit)
    const merged = mergeRecords(before, after, records(fresh))
    const order = [...after.keys()]
    // Keep native ordering for content-only edits. A move or insertion
    // changes the browser order independently of the records' contents.
    if (
      equal(
        [...before.keys()].filter((id) => after.has(id)),
        order,
      )
    ) {
      result[key] = [...merged.values()]
    } else {
      result[key] = [
        ...order.filter((id) => merged.has(id)).map((id) => merged.get(id)),
        ...[...merged.values()].filter((row) => !after.has(row.id)),
      ]
    }
  }
  return JSON.stringify(result)
}

class History {
  added = []
  hidden = new Set()

  update(rows, op) {
    const visible = () =>
      [...this.added, ...rows].filter((row) => !this.hidden.has(row.id))
    switch (op.action) {
      case "list":
        break
      case "delete":
        this.hidden.add(op.id)
        break
      case "deleteAll":
        for (const row of visible()) this.hidden.add(row.id)
        break
      case "save":
        if (
          op.command.trim() &&
          !op.command.includes(".dlo/run") &&
          visible()[0]?.command !== op.command
        )
          this.added.unshift({
            id: randomUUID() + ".txt",
            date: new Date().toISOString(),
            command: op.command,
          })
        break
      default:
        throw new Error("Unknown history operation")
    }
    return visible()
  }
}

function sameSettings(actual, expected) {
  if (actual == null || expected == null) return actual === (expected ?? null)
  return equal(JSON.parse(actual), JSON.parse(expected))
}

// Only build read requests to Rust. Never forward a client-supplied mutation.
export function preview(read) {
  const commands = new Map()
  const histories = new Map()
  let previous,
    edited,
    ready = false
  let user, installed, runner
  function history(key) {
    if (!histories.has(key)) histories.set(key, new History())
    return histories.get(key)
  }

  async function settings(activeUser = user) {
    if (
      !Number.isInteger(activeUser) ||
      activeUser < 1 ||
      activeUser > 0xffffffff ||
      activeUser !== user
    )
      throw new Error("Library changed. Refresh before editing.")
    const live = await read({ command: "read_runner", activeUser })
    if (activeUser !== user || live.activeUser !== activeUser)
      throw new Error("Library changed. Refresh before editing.")
    if (edited !== undefined)
      edited = refreshSettings(previous, edited, live.settings)
    previous = live.settings
    return { ...live, settings: edited ?? previous, ready: ready || live.ready }
  }

  return async (request) => {
    const { command } = request
    if (command === "preview_command")
      return read({ command, appId: request.appId, settings: request.settings })
    if (command === "get_library") {
      const library = await read({ command })
      if (user !== library.activeUser) {
        commands.clear()
        histories.clear()
        edited = undefined
        ready = false
      }
      user = library.activeUser
      runner = library.usesRunner
      installed = new Map()
      for (const game of library.games) {
        // A replaced shortcut may reuse an app ID. Bind preview commands and
        // history to the same identity as the native reader.
        installed.set(game.appId, game)
        const key = game.shortcutId ?? game.appId
        game.launchOptions = commands.get(key) ?? game.launchOptions
      }
      library.canWrite = Boolean(user)
      library.ipcStatus = user
        ? "Preview only. Edits stay in this browser session."
        : "No active account. Preview is read-only."
      return library
    }
    if (command === "read_store_json")
      return read({ command, url: request.url })
    if (command === "read_runner" && runner) return settings(request.activeUser)

    if (command === "save_runner_catalog" && runner) {
      const { change } = request
      if (
        !user ||
        change.activeUser !== user ||
        !sameSettings(
          (await settings(change.activeUser)).settings,
          change.expectedSettings,
        )
      )
        throw new Error("Library changed. Refresh before editing.")
      const next = JSON.parse(change.settings)
      if (
        !next?.profiles ||
        !Array.isArray(next.launchOptions) ||
        !Array.isArray(next.environmentVariableMerges)
      )
        throw new Error("Invalid preview settings")
      edited = change.settings
      return null
    }
    const change = command === "save_runner_settings" ? request.change : request
    const { appId, activeUser, shortcutId } = change
    const game = installed?.get(appId)
    if (!user || activeUser !== user || !game || game.shortcutId !== shortcutId)
      throw new Error("Refresh the library before editing.")
    if (
      game.readOnlyReason &&
      command !== "get_live_launch_options" &&
      !(command === "runner_history" && request.operation?.action === "list")
    )
      throw new Error(game.readOnlyReason)
    const key = shortcutId ?? appId
    const target = { appId, activeUser, ...(shortcutId && { shortcutId }) }
    if (command === "runner_history" && runner) {
      const rows = await read({
        command,
        ...target,
        operation: { action: "list" },
      })
      return history(key).update(rows, request.operation)
    }
    if (
      ![
        "get_live_launch_options",
        "save_launch_options",
        "save_runner_settings",
      ].includes(command)
    )
      throw new Error("Unsupported browser request")
    const live = await read({
      command: "get_live_launch_options",
      ...target,
    })
    const current = commands.get(key) ?? live
    if (command === "get_live_launch_options") return current
    const snapshot = runner && (await settings(activeUser))
    if (
      change.expectedValue !== current ||
      (runner && !sameSettings(snapshot.settings, change.expectedSettings))
    )
      throw new Error("Library changed. Refresh before editing.")

    if (command === "save_runner_settings" && runner) {
      const next = JSON.parse(change.settings)
      if (
        !next?.profiles ||
        !Array.isArray(next.launchOptions) ||
        !Array.isArray(change.originals)
      )
        throw new Error("Invalid preview settings")
      for (const original of change.originals)
        history(key).update([], { action: "save", command: original })
      edited = change.settings
      ready ||= change.managed === true
      return null
    }
    const value = request.launchOptions
    if (
      command !== "save_launch_options" ||
      typeof value !== "string" ||
      value.includes("\0")
    )
      throw new Error("Invalid preview command")
    // Applying a managed command requires a prepared runner, just as on disk.
    if (
      runner &&
      value === "~/.dlo/run %command%" &&
      (!snapshot.ready || !snapshot.settings)
    )
      throw new Error(
        "Existing ~/.dlo launcher is unrecognized or incomplete. Repair it before managing launch options. No launcher was replaced.",
      )
    if (value === live) commands.delete(key)
    else commands.set(key, value)
    return {
      appId,
      savedValue: value,
      message: "Saved in browser preview only.",
    }
  }
}
