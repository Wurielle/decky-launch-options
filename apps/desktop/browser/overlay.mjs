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
    const merged = mergeRecords(records(base), records(edit), records(fresh))
    result[key] = [...merged.values()]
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

// Only build read requests to Rust. Never forward a client-supplied mutation.
export function preview(read) {
  const commands = new Map()
  const histories = new Map()
  let previous,
    edited,
    ready = false
  let user, installed, runner
  function history(appId) {
    if (!histories.has(appId)) histories.set(appId, new History())
    return histories.get(appId)
  }

  async function settings() {
    const live = await read({ command: "read_runner" })
    if (edited !== undefined)
      edited = refreshSettings(previous, edited, live.settings)
    previous = live.settings
    return { ...live, settings: edited ?? previous, ready: ready || live.ready }
  }

  return async (request) => {
    const { command } = request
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
      installed = new Set(library.games.map((game) => game.appId))
      for (const game of library.games)
        game.launchOptions = commands.get(game.appId) ?? game.launchOptions
      library.canWrite = Boolean(user)
      library.ipcStatus = user
        ? "Preview only. Edits stay in this browser session."
        : "No active account. Preview is read-only."
      return library
    }
    if (command === "read_store_json")
      return read({ command, url: request.url })
    if (command === "read_runner" && runner) return settings()

    if (command === "save_runner_catalog" && runner) {
      const { change } = request
      if (
        !user ||
        change.activeUser !== user ||
        (await settings()).settings !== (change.expectedSettings ?? null)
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
    const { appId, activeUser } = change
    if (!user || activeUser !== user || !installed.has(appId))
      throw new Error("Refresh the library before editing.")
    if (command === "runner_history" && runner) {
      const rows = await read({
        command,
        appId,
        activeUser,
        operation: { action: "list" },
      })
      return history(appId).update(rows, request.operation)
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
      appId,
      activeUser,
    })
    const current = commands.get(appId) ?? live
    if (command === "get_live_launch_options") return current
    if (
      change.expectedValue !== current ||
      (runner &&
        (await settings()).settings !== (change.expectedSettings ?? null))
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
        history(appId).update([], { action: "save", command: original })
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
    if (value === live) commands.delete(appId)
    else commands.set(appId, value)
    return {
      appId,
      savedValue: value,
      message: "Saved in browser preview only.",
    }
  }
}
