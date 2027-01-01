import type { StoreAppSnapshot } from "launch-options-core/adapters"
import { afterEach, expect, test, vi } from "vitest"
import { libraryPreferences, openCore, type DesktopCore } from "./desktop-core"
import * as steam from "./steam"

let session: DesktopCore | undefined
afterEach(() => {
  session?.dispose()
  localStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test("management migrates per account while display preferences remain global", () => {
  localStorage.setItem(
    "dlo.desktop.preferences",
    JSON.stringify({
      autoManageByScope: { steam: false, "steam-non-steam": true },
      showCommands: true,
    }),
  )
  const first = libraryPreferences(42)
  expect(first.state.autoManageByScope.steam).toBe(false)
  first.setState((draft) => {
    draft.autoManageByScope.steam = true
    draft.autoManageByScope["steam-non-steam"] = false
    draft.useHierarchy = false
  })
  const second = libraryPreferences(43)
  expect(second.state).toMatchObject({
    autoManageByScope: { steam: false, "steam-non-steam": true },
    showCommands: true,
    useHierarchy: false,
  })
  second.setState((draft) => {
    draft.autoManageByScope["steam-non-steam"] = false
    draft.launchOptionSort = "local-active"
  })
  expect(libraryPreferences(42).state).toMatchObject({
    autoManageByScope: { steam: true, "steam-non-steam": false },
    launchOptionSort: "local-active",
  })
  expect(libraryPreferences(43).state.autoManageByScope).toEqual({
    steam: false,
    "steam-non-steam": false,
  })
  expect(libraryPreferences(44).state.autoManageByScope).toEqual({
    steam: false,
    "steam-non-steam": true,
  })
  expect(libraryPreferences(0).state.autoManageByScope.steam).toBe(false)
})

test("missing identity cannot open account zero as a writable Windows shortcut", async () => {
  const events = { updated: vi.fn(), synced: vi.fn(), notify: vi.fn() }
  session = await openCore(
    0,
    3123456789,
    "%command%",
    true,
    events,
    undefined,
    "shortcut",
  )
  expect(session.windowsShortcut).toBe(false)
  expect(session.preferences.state.autoManageByScope.steam).toBe(false)
  await expect(
    session.platform.saveBackup("3123456789", "-old"),
  ).rejects.toThrow("read-only")
  expect(localStorage.length).toBe(0)
})

test("malformed account switches never re-enable management", () => {
  localStorage.setItem(
    "dlo.desktop.preferences",
    JSON.stringify({
      autoManageByAccount: { "steam.42": { steam: "false" } },
    }),
  )
  expect(libraryPreferences(42).state.autoManageByScope.steam).toBe(false)
  expect(libraryPreferences(43).state.autoManageByScope.steam).toBe(true)
})

async function setup() {
  localStorage.setItem(
    "dlo.desktop.steam.42",
    JSON.stringify({
      launchOptions: [
        { id: "log", name: "Log", on: "-log" },
        {
          id: "none",
          name: "Mode",
          valueId: "mode",
          on: "",
          fallbackValue: true,
        },
        { id: "low", name: "Mode", valueId: "mode", on: "-low" },
        { id: "high", name: "Mode", valueId: "mode", on: "-high" },
      ],
    }),
  )
  const save = vi
    .spyOn(steam, "saveOptions")
    .mockImplementation(async (appId, _, savedValue) => ({
      appId,
      savedValue,
      message: "",
    }))
  const events = { updated: vi.fn(), synced: vi.fn(), notify: vi.fn() }
  const core = await openCore(42, 123, "-original", true, events)
  session = core
  vi.useFakeTimers()
  // Settle local settings and promise jobs without advancing the clock or
  // forcing the desktop adapter to flush pending text.
  async function settle() {
    await core.settings.flush()
    await vi.advanceTimersByTimeAsync(0)
  }
  return { core, actions: core.settings.actions, settle, save, events }
}

test("dispatches switches and selections on the same clock tick with the last verified value", async () => {
  const { actions, settle, save } = await setup()
  actions.setAppLaunchOptionState("123", "log", true)
  await settle()
  expect(save).toHaveBeenCalledWith(123, 42, "-original -log", "-original")
  actions.setAppValueIdState("123", "mode", "high")
  await settle()
  expect(save).toHaveBeenLastCalledWith(
    123,
    42,
    "-original -log -high",
    "-original -log",
  )
})

test("coalesces typing but includes the latest draft in a discrete edit and backs up once", async () => {
  const { actions, settle, save, core } = await setup()
  for (const draft of ["-draft", "-finished"]) {
    actions.setAppOriginalLaunchOptions("123", draft)
    await settle()
    await vi.advanceTimersByTimeAsync(349)
    expect(save).not.toHaveBeenCalled()
  }
  actions.setAppLaunchOptionState("123", "log", true)
  await settle()
  expect(save).toHaveBeenCalledWith(123, 42, "-finished -log", "-original")
  await vi.advanceTimersByTimeAsync(350)
  expect(save).toHaveBeenCalledTimes(1)
  expect(await core.platform.listBackups("123")).toEqual([
    expect.objectContaining({ command: "-original" }),
  ])
})

test("drains edits during a slow write, skipping superseded jobs and verifying in order", async () => {
  const { actions, core, settle, save, events } = await setup()
  let release!: () => void
  save.mockImplementationOnce(
    (appId, _, savedValue) =>
      new Promise((resolve) => {
        release = () => resolve({ appId, savedValue, message: "" })
      }),
  )
  actions.setAppLaunchOptionState("123", "log", true)
  await settle()
  expect(save).toHaveBeenCalledTimes(1)
  const done = vi.fn()
  const flushing = core.flush().then(done)
  await settle()
  actions.setAppValueIdState("123", "mode", "low")
  await settle()
  actions.setAppValueIdState("123", "mode", "high")
  await settle()
  expect(core.previewSource()).toMatchObject({
    profiles: {
      "123": {
        originalLaunchOptions: "-original",
        state: { log: true, high: true },
      },
    },
  })
  expect(save).toHaveBeenCalledTimes(1)
  expect(done).not.toHaveBeenCalled()
  release()
  await flushing
  expect(save).toHaveBeenCalledTimes(2)
  expect(save).toHaveBeenLastCalledWith(
    123,
    42,
    "-original -log -high",
    "-original -log",
  )
  expect(events.updated.mock.calls).toEqual([
    ["-original -log"],
    ["-original -log -high"],
  ])
})

test("a new settings tail without a scheduled sync adds just one drain pass", async () => {
  const { core, save } = await setup()
  const tail = vi.spyOn(core.settings, "flush")
  const closing = core.flush()
  // Even an unchanged edit goes through settings preflight. It has no timer
  // or Steam job to signal that the first pass needs another look.
  const edit = core.settings.update(() => {})
  await Promise.all([closing, edit])
  // Each pass reads the tail at entry and checks it after the profile barrier.
  expect(tail).toHaveBeenCalledTimes(4)
  expect(save).not.toHaveBeenCalled()
})

test("keeps failed verification visible to flush and never advances the expected command on failure", async () => {
  const { actions, core, settle, save, events } = await setup()
  save.mockResolvedValueOnce({
    appId: 123,
    savedValue: "-unexpected",
    message: "",
  })
  actions.setAppLaunchOptionState("123", "log", true)
  await settle()
  await expect(core.flush()).rejects.toThrow("different value")
  expect(events.notify).toHaveBeenCalledTimes(1)
  expect(events.updated).not.toHaveBeenCalled()
  actions.setAppValueIdState("123", "mode", "low")
  await settle()
  expect(save).toHaveBeenLastCalledWith(
    123,
    42,
    "-original -log -low",
    "-original",
  )
  await core.flush()
})

test("keeps discrete changes local while automatic management is disabled", async () => {
  const { actions, core, settle, save } = await setup()
  actions.setAppDisableAutoManageLaunchOptions("123", true)
  await settle()
  actions.setAppLaunchOptionState("123", "log", true)
  await core.flush()
  expect(save).not.toHaveBeenCalled()
  expect(core.previewSource()).toBe("-original")
})

test("shortcut management is independent, persists opt-in and writes a direct override only on Apply", async () => {
  const save = vi
    .spyOn(steam, "saveOptions")
    .mockImplementation(async (appId, _, savedValue) => ({
      appId,
      savedValue,
      message: "",
    }))
  const events = { updated: vi.fn(), synced: vi.fn(), notify: vi.fn() }
  const id = "3123456789"
  const core = await openCore(
    42,
    Number(id),
    "-old",
    true,
    events,
    undefined,
    "identity",
  )
  session = core
  let live!: StoreAppSnapshot
  core.store.subscribeApp(id, (snapshot) => {
    live = snapshot
  })
  expect(live.autoManageScopeId).toBe("steam-non-steam")
  expect(core.preferences.state.autoManageByScope).toMatchObject({
    steam: true,
    "steam-non-steam": false,
  })
  const file = core.platform.formatExecutablePath("C:\\Games Beta\\Game.exe")
  expect(file).toBe('"C:\\Games Beta\\Game.exe"')
  core.settings.actions.setAppOverrideCommand(id, file)
  core.settings.actions.setAppOverrideCommandEnabled(id, true)
  core.preferences.setState((draft) => {
    draft.autoManageByScope.steam = false
  })
  await core.flush()
  expect(save).not.toHaveBeenCalled()
  const reviewed = live
  await core.sync.applyManagedCommand(reviewed)
  expect(save).toHaveBeenCalledExactlyOnceWith(
    Number(id),
    42,
    file + " -old",
    "-old",
    undefined,
    "identity",
  )
  expect(core.previewSource()).toBe(file + " -old")
  expect(core.preferences.state.autoManageByScope["steam-non-steam"]).toBe(
    false,
  )
  await expect(core.sync.applyManagedCommand(reviewed)).rejects.toThrow(
    "Launch options changed",
  )
  expect(save).toHaveBeenCalledOnce()
  core.dispose()
  session = await openCore(
    42,
    Number(id),
    file + " -old",
    true,
    events,
    undefined,
    "identity",
  )
  expect(session.settings.actions.getAppOverrideCommand(id)).toBe(file)
  expect(session.settings.actions.getAppOriginalLaunchOptions(id)).toBe("-old")
  session.preferences.setState((draft) => {
    draft.autoManageByScope["steam-non-steam"] = true
  })
  session.settings.actions.setAppOverrideCommandEnabled(id, false)
  await session.flush()
  expect(save).toHaveBeenLastCalledWith(
    Number(id),
    42,
    "-old",
    file + " -old",
    undefined,
    "identity",
  )
  expect(libraryPreferences(42).state.autoManageByScope).toEqual({
    steam: false,
    "steam-non-steam": true,
  })
})

test("direct Apply after Revert restores the original arguments once", async () => {
  const { core, actions, save } = await setup()
  let live!: StoreAppSnapshot
  core.store.subscribeApp("123", (snapshot) => {
    live = snapshot
  })
  actions.setAppDisableAutoManageLaunchOptions("123", true)
  actions.setAppLaunchOptionState("123", "log", true)
  await core.flush()
  await core.sync.applyManagedCommand(live)
  await core.sync.revertToOriginal(live)
  await core.flush()
  expect(live.currentCommand).toBe("-original")
  expect(actions.getAppOriginalLaunchOptions("123")).toBe("")
  await core.sync.applyManagedCommand(live)
  expect(save).toHaveBeenLastCalledWith(123, 42, "-original -log", "-original")
  expect(actions.getAppOriginalLaunchOptions("123")).toBe("-original")
})

test("reapplying direct edits never folds the last composed command into an empty Original", async () => {
  localStorage.setItem(
    "dlo.desktop.steam.42",
    JSON.stringify({
      launchOptions: [
        { id: "old", name: "Old", on: "-old", enableGlobally: true },
        { id: "new", name: "New", on: "-new" },
      ],
      profiles: {
        123: {
          state: {},
          originalLaunchOptions: "",
          disableAutoManageLaunchOptions: true,
        },
      },
    }),
  )
  localStorage.setItem("dlo.desktop.steam.42.applied.123", "-old")
  const save = vi
    .spyOn(steam, "saveOptions")
    .mockImplementation(async (appId, _, savedValue) => ({
      appId,
      savedValue,
      message: "",
    }))
  const core = await openCore(42, 123, "-old", true, {
    updated: vi.fn(),
    synced: vi.fn(),
    notify: vi.fn(),
  })
  session = core
  let live!: StoreAppSnapshot
  core.store.subscribeApp("123", (snapshot) => {
    live = snapshot
  })
  core.settings.actions.setAppLaunchOptionState("123", "new", true)
  await core.flush()
  await core.sync.applyManagedCommand(live)
  expect(save).toHaveBeenCalledExactlyOnceWith(123, 42, "-old -new", "-old")
  expect(core.settings.actions.getAppOriginalLaunchOptions("123")).toBe("")
})
