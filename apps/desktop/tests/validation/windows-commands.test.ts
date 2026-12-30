// The Windows adapter passes no Linux runner. Stub only the native save
// boundary, so composition, per-account state and shutdown flush stay real.
import { afterEach, expect, test, vi } from "vitest"
import { openCore, type DesktopCore } from "../../src/app/desktop-core"
import * as steam from "../../src/app/steam"

let editor: DesktopCore | undefined
afterEach(() => {
  editor?.dispose()
  localStorage.clear()
  vi.restoreAllMocks()
})

const original = String.raw`%command% -profile "A B" -data "C:\Games\資料"`
const executable = String.raw`C:\Games Beta\日本語\Game.exe`

async function open(command: string, account = 42) {
  editor?.dispose()
  const events = { updated: vi.fn(), synced: vi.fn(), notify: vi.fn() }
  editor = await openCore(account, 7, command, true, events)
  return editor
}

test("Windows direct override survives reopen, keeps original arguments and stays account-local", async () => {
  const save = vi
    .spyOn(steam, "saveOptions")
    .mockImplementation(async (appId, _, savedValue) => ({
      appId,
      savedValue,
      message: "",
    }))
  const core = await open(original)
  expect(save).not.toHaveBeenCalled()
  const formatted = core.platform.formatExecutablePath(executable)
  expect(formatted).toBe('"' + executable + '"')
  core.settings.actions.setAppOverrideCommand("7", formatted)
  core.settings.actions.setAppOverrideCommandEnabled("7", true)
  await core.flush()
  const expected = original.replace("%command%", formatted)
  expect(save).toHaveBeenCalledExactlyOnceWith(7, 42, expected, original)
  expect(core.previewCommand()).toBe(expected)

  const other = await open("-different", 43)
  expect(other.previewCommand()).toBe("-different")
  expect(other.settings.actions.getAppOverrideCommand("7")).toBeFalsy()
  const reopened = await open(expected)
  expect(reopened.settings.actions.getAppOriginalLaunchOptions("7")).toBe(
    original,
  )
  expect(save).toHaveBeenCalledOnce()
  reopened.settings.actions.setAppOverrideCommandEnabled("7", false)
  await reopened.flush()
  expect(save).toHaveBeenLastCalledWith(7, 42, original, expected)
})

test("Windows shutdown flush rejects an unconfirmed direct edit and retries against the last verified command", async () => {
  const save = vi
    .spyOn(steam, "saveOptions")
    .mockResolvedValueOnce({
      appId: 7,
      savedValue: "-unexpected",
      message: "",
    })
    .mockImplementation(async (appId, _, savedValue) => ({
      appId,
      savedValue,
      message: "",
    }))
  const core = await open(original)
  core.settings.actions.setAppOriginalLaunchOptions("7", "-pending")
  await expect(core.flush()).rejects.toThrow(
    "The client returned a different value",
  )
  expect(save).toHaveBeenCalledExactlyOnceWith(7, 42, "-pending", original)
  expect(core.settings.actions.getAppOriginalLaunchOptions("7")).toBe(
    "-pending",
  )
  core.settings.actions.setAppOriginalLaunchOptions("7", "-retry")
  await core.flush()
  expect(save).toHaveBeenLastCalledWith(7, 42, "-retry", original)
  expect(
    (await core.platform.listBackups("7")).map((row) => row.command),
  ).toContain(original)
})
