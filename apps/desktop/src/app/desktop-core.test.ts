import { afterEach, expect, test, vi } from "vitest"
import { openCore, type DesktopCore } from "./desktop-core"
import * as steam from "./steam"

let session: DesktopCore | undefined
afterEach(() => {
  session?.dispose()
  localStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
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
  expect(core.previewCommand()).toBe("-original -log -high")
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
  expect(core.previewCommand()).toBe("-original")
})
