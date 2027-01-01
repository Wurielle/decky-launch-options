import { expect, test } from "vitest"
import { preview, refreshSettings } from "./overlay.mjs"

test("draft previews only forward a read, even without a library or account", async () => {
  const command = "preview_command"
  const settings = {
    profiles: {},
    launchOptions: [],
    environmentVariableMerges: [],
  }
  const invoke = preview(async (request) => {
    expect(request).toEqual({ command, appId: 7, settings })
    return "%command%"
  })
  expect(
    await invoke({
      command,
      appId: 7,
      settings,
      path: "other.py",
      activeUser: 42,
    }),
  ).toBe("%command%")
})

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

test("a saved reorder survives native profile changes and fresh definitions", async () => {
  const a = { id: "a" }
  const b = { id: "b" }
  const base = {
    profiles: {},
    launchOptions: [a, b],
    environmentVariableMerges: [],
  }
  let settings = JSON.stringify(base)
  const invoke = preview(async ({ command }) => {
    if (command === "get_library")
      return { activeUser: 42, usesRunner: true, games: [] }
    expect(command).toBe("read_runner")
    return { activeUser: 42, settings }
  })
  await invoke({ command: "get_library" })
  await invoke({
    command: "save_runner_catalog",
    change: {
      activeUser: 42,
      expectedSettings: settings,
      settings: JSON.stringify({ ...base, launchOptions: [b, a] }),
    },
  })
  const read = async () =>
    JSON.parse(
      (await invoke({ command: "read_runner", activeUser: 42 })).settings,
    )
  const profiles = { 7: { originalLaunchOptions: "-new" } }
  settings = JSON.stringify({ ...base, profiles })
  expect(await read()).toEqual({ ...base, profiles, launchOptions: [b, a] })
  const updated = { ...a, on: "-updated" }
  const added = { id: "c" }
  settings = JSON.stringify({ ...base, launchOptions: [updated, b, added] })
  expect((await read()).launchOptions).toEqual([b, updated, added])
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
        expect(request.activeUser).toBe(user)
        return { activeUser: user, settings: null, ready: false }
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

test("Linux preview checks the current account before reading or merging a snapshot", async () => {
  let user = 42
  let responseUser = user
  const reads = []
  const initial =
    '{"profiles":{},"launchOptions":[],"environmentVariableMerges":[]}'
  const invoke = preview(async (request) => {
    if (request.command === "get_library")
      return { activeUser: user, games: [], usesRunner: true }
    expect(request).toEqual({ command: "read_runner", activeUser: user })
    reads.push(request.activeUser)
    return { activeUser: responseUser, settings: initial, ready: false }
  })
  const refresh = () => invoke({ command: "get_library" })
  const load = (activeUser) => invoke({ command: "read_runner", activeUser })
  await refresh()
  for (const invalid of [0, null, "42", 43])
    await expect(load(invalid)).rejects.toThrow("Library changed")
  expect(reads).toEqual([])
  const edited = JSON.stringify({
    ...JSON.parse(initial),
    profiles: { 7: { originalLaunchOptions: "private" } },
  })
  await invoke({
    command: "save_runner_catalog",
    change: {
      activeUser: 42,
      expectedSettings:
        '{ "launchOptions": [], "environmentVariableMerges": [], "profiles": {} }',
      settings: edited,
    },
  })
  expect((await load(42)).settings).toBe(edited)
  responseUser = 43
  await expect(load(42)).rejects.toThrow("Library changed")
  user = 43
  await refresh()
  await expect(load(42)).rejects.toThrow("Library changed")
  expect((await load(43)).settings).toBe(initial)
  expect(reads).toEqual([42, 42, 42, 43])
})

test("the preview accepts catalog changes without an installed game or a native write", async () => {
  const invoke = preview(async ({ command }) => {
    if (command === "get_library")
      return { activeUser: 7, games: [], usesRunner: true }
    if (command === "read_runner")
      return { activeUser: 7, settings: null, ready: false }
    throw new Error("Unexpected native command")
  })
  await invoke({ command: "get_library" })
  const change = {
    activeUser: 7,
    expectedSettings: null,
    settings: JSON.stringify({
      profiles: {},
      launchOptions: [{ id: "x" }],
      environmentVariableMerges: [{ id: "a", name: "A", delimiter: "," }],
    }),
  }
  const command = "save_runner_catalog"
  await expect(
    invoke({ command, change: { ...change, activeUser: 8 } }),
  ).rejects.toThrow("Library changed")
  await invoke({ command, change })
  await expect(invoke({ command, change })).rejects.toThrow("Library changed")
  expect(await invoke({ command: "read_runner" })).toEqual({
    activeUser: 7,
    settings: change.settings,
    ready: false,
  })
})

test("Store downloads send only the read command and URL to the native reader", async () => {
  const request = {
    command: "read_store_json",
    url: "https://example.test/store.json",
  }
  const invoke = preview(async (input) => {
    expect(input).toEqual(request)
    return { status: 404 }
  })
  expect(
    await invoke({
      ...request,
      headers: { cookie: "ignored" },
      method: "POST",
    }),
  ).toEqual({ status: 404 })
})

test("extensionless Store metadata retains native validation in preview", async () => {
  const request = {
    command: "read_store_json",
    url: "https://example.test/manifest",
  }
  const store = {
    name: "Store",
    description: "",
    type: "github",
    github: { branch: "main", repository: "a/b" },
  }
  let valid = true
  const invoke = preview(async (input) => {
    expect(input).toEqual(request)
    return valid ? { status: 200, body: store } : { status: 200 }
  })
  expect(await invoke(request)).toEqual({ status: 200, body: store })
  valid = false
  expect(await invoke(request)).toEqual({ status: 200 })
})

test("manual Apply binds commands and backups to the same shortcut, in memory only", async () => {
  const app = { appId: 0x8000002a, activeUser: 42, shortcutId: "first" }
  let identity = app.shortcutId
  const invoke = preview(async (input) => {
    if (input.command === "get_library")
      return {
        activeUser: 42,
        usesRunner: true,
        games: [
          {
            appId: app.appId,
            shortcutId: identity,
            launchOptions: "-windowed",
          },
        ],
      }
    if (input.command === "read_runner")
      return { activeUser: 42, settings: null, ready: false }
    expect(input.shortcutId).toBe(identity)
    if (input.command === "get_live_launch_options") return "-windowed"
    if (input.command === "runner_history") {
      expect(input.operation).toEqual({ action: "list" })
      return []
    }
    throw new Error("Unexpected native command")
  })
  const refresh = async () =>
    (await invoke({ command: "get_library" })).games[0]
  const read = { command: "get_live_launch_options", ...app }
  const history = {
    command: "runner_history",
    ...app,
    operation: { action: "list" },
  }
  const expectedValue = (await refresh()).launchOptions
  for (const shortcutId of [undefined, "stale"])
    await expect(invoke({ ...read, shortcutId })).rejects.toThrow("Refresh")
  const settings = '{"profiles":{},"launchOptions":[]}'
  const launchOptions = "~/.dlo/run %command%"
  const apply = {
    command: "save_launch_options",
    ...app,
    launchOptions,
    expectedValue,
    expectedSettings: settings,
  }
  await expect(invoke({ ...apply, expectedSettings: null })).rejects.toThrow(
    "launcher",
  )
  await invoke({
    command: "save_runner_settings",
    change: {
      ...app,
      expectedValue,
      expectedSettings: null,
      settings,
      managed: true,
      originals: [expectedValue],
    },
  })
  expect(await invoke(read)).toBe(expectedValue)
  expect((await invoke(history))[0].command).toBe(expectedValue)
  await invoke(apply)
  await expect(invoke(apply)).rejects.toThrow("Library changed")
  expect((await refresh()).launchOptions).toBe(launchOptions)
  identity = "replacement"
  expect((await refresh()).launchOptions).toBe(expectedValue)
  await expect(invoke(read)).rejects.toThrow("Refresh")
  expect(await invoke({ ...history, shortcutId: identity })).toEqual([])
})

test("read-only shortcuts and local picker actions never reach native writers", async () => {
  const app = { appId: 0x8000002a, activeUser: 42, shortcutId: "sample" }
  const invoke = preview(async ({ command }) => {
    if (command === "get_library")
      return {
        activeUser: 42,
        usesRunner: true,
        games: [
          { ...app, launchOptions: "-windowed", readOnlyReason: "Read only" },
        ],
      }
    if (command === "get_live_launch_options") return "-windowed"
    if (command === "runner_history") return []
    throw new Error("Unexpected native command")
  })
  for (const command of [
    "pick_file",
    "get_debug_log",
    "pick_log_file",
    "read_log_file",
  ])
    await expect(invoke({ command })).rejects.toThrow("Refresh")
  await invoke({ command: "get_library" })
  expect(await invoke({ ...app, command: "get_live_launch_options" })).toBe(
    "-windowed",
  )
  const history = { ...app, command: "runner_history" }
  expect(await invoke({ ...history, operation: { action: "list" } })).toEqual(
    [],
  )
  await expect(
    invoke({ ...history, operation: { action: "deleteAll" } }),
  ).rejects.toThrow("Read only")
  await expect(
    invoke({
      ...app,
      command: "save_launch_options",
      expectedValue: "-windowed",
      launchOptions: "",
    }),
  ).rejects.toThrow("Read only")
  await expect(
    invoke({ command: "save_runner_settings", change: app }),
  ).rejects.toThrow("Read only")
})
