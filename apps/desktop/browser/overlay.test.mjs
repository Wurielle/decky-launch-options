import { expect, test } from "vitest"
import { preview, refreshSettings } from "./overlay.mjs"

test("refresh preserves only edited profiles and option definitions", () => {
  const base = {
    profiles: { 1: { a: 1 }, 2: { a: 2 } },
    launchOptions: [
      { id: "removed" },
      { id: "edited", on: "before" },
      { id: "native" },
    ],
  }
  const edited = {
    profiles: { 1: { a: 3 }, 2: { a: 2 } },
    launchOptions: [{ id: "edited", on: "preview" }, { id: "native" }],
  }
  const fresh = {
    profiles: { 1: { a: 4 }, 2: { a: 5 } },
    launchOptions: [
      ...base.launchOptions.slice(0, 2),
      { id: "native", on: "updated" },
      { id: "new" },
    ],
  }
  const value = refreshSettings(
    ...[base, edited, fresh].map((s) => JSON.stringify(s)),
  )
  expect(JSON.parse(value)).toEqual({
    profiles: { 1: { a: 3 }, 2: { a: 5 } },
    launchOptions: [
      { id: "edited", on: "preview" },
      { id: "native", on: "updated" },
      { id: "new" },
    ],
  })
})

test("commands, settings and history never forward writes to the native reader", async () => {
  let user = 42
  let value = "before"
  const invoke = preview(async (request) => {
    switch (request.command) {
      case "get_library":
        return {
          activeUser: user,
          usesRunner: true,
          games: [
            { appId: 1, launchOptions: value },
            { appId: 2, launchOptions: value },
          ],
        }
      case "read_runner":
        return { settings: null, ready: false }
      case "get_live_launch_options":
        return value
      case "runner_history":
        expect(request.operation).toEqual({ action: "list" })
        return [{ id: "original", command: "before" }]
      default:
        throw new Error("Unexpected native command")
    }
  })
  const refresh = () => invoke({ command: "get_library" })
  const app = { activeUser: user, appId: 1 }
  await refresh()
  const settings = '{"profiles":{},"launchOptions":[]}'
  await invoke({
    command: "save_runner_settings",
    change: {
      ...app,
      expectedValue: value,
      expectedSettings: null,
      settings,
      managed: true,
      originals: ["test"],
    },
  })
  const history = (action) =>
    invoke({ command: "runner_history", ...app, operation: { action } })
  expect(await history("list")).toHaveLength(2)
  expect(await history("deleteAll")).toEqual([])
  const save = {
    command: "save_launch_options",
    ...app,
    expectedValue: value,
    launchOptions: "test",
    expectedSettings: settings,
  }
  await invoke(save)
  await expect(invoke(save)).rejects.toThrow("Library changed")
  value = "fresh"
  expect((await refresh()).games.map((g) => g.launchOptions)).toEqual([
    "test",
    "fresh",
  ])
  expect((await invoke({ command: "read_runner" })).settings).toBe(settings)
  await expect(invoke({ ...app, command: "run_app" })).rejects.toThrow(
    "Unsupported",
  )
  await expect(
    invoke({ ...app, command: "get_live_launch_options", appId: 3 }),
  ).rejects.toThrow("Refresh")
  user++
  expect((await refresh()).games[0].launchOptions).toBe("fresh")
  expect((await invoke({ command: "read_runner" })).settings).toBeNull()
  await expect(history("list")).rejects.toThrow("Refresh")
})
