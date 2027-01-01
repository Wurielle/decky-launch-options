// Only mock the native boundary. Keep direct writes, migration, per-account
// state and shutdown flush real for both preview and native Windows.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks"
import type { StoreAppSnapshot } from "launch-options-core/adapters"
import { afterEach, expect, test, vi } from "vitest"
import {
  openCatalog,
  openCore,
  type DesktopCore,
} from "../../src/app/desktop-core"
import { readRunner, type RunnerSnapshot } from "../../src/app/runner"
import { matchesWindowsDirectCommand } from "../../src/app/options"
import * as steam from "../../src/app/steam"

let editor: DesktopCore | undefined
afterEach(() => {
  editor?.dispose()
  clearMocks()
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
  expect(core.previewSource()).toMatchObject({
    profiles: {
      7: {
        overrideCommandEnabled: true,
        overrideCommand: formatted,
        originalLaunchOptions: original,
      },
    },
  })

  const other = await open("-different", 43)
  expect(other.previewSource()).toMatchObject({
    profiles: { 7: { originalLaunchOptions: "-different" } },
  })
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

const key = "dlo.desktop.steam.42"
const home = String.raw`C:\Users\O'Brien 日本語`
const windowsCommand = String.raw`"C:\Windows\System32\cmd.exe" /d /v:off /s /c ""C:\Users\O'Brien 日本語\.dlo\run.cmd" %command%"`
const shortcutId = "verified-shortcut"
const shortcutApp = 3123456789
const catalog = {
  profiles: {},
  launchOptions: [{ id: "log", name: "Log", on: "-log" }],
}

function native(
  current: string,
  file: object | null = catalog,
  shortcut = false,
) {
  const appId = shortcut ? shortcutApp : 7
  const id = String(appId)
  let runner: RunnerSnapshot = {
    home,
    windowsCommand,
    activeUser: 42,
    ready: false,
    settings: file && JSON.stringify(file),
  }
  const save = vi.fn(async (change) => {
    expect(change.activeUser).toBe(42)
    expect(change.expectedSettings).toBe(runner.settings)
    if ("appId" in change) expect(change.expectedValue).toBe(current)
  })
  const write = vi.fn(async (args) => {
    expect(args).toEqual({
      activeUser: 42,
      appId,
      expectedValue: current,
      expectedSettings: runner.settings,
      launchOptions: expect.any(String),
      ...(shortcut && { shortcutId }),
    })
    current = args.launchOptions
    return { appId, savedValue: current }
  })
  const history = vi.fn().mockResolvedValue([])
  mockIPC(async (name, payload) => {
    const args = payload as Record<string, any>
    if (name === "read_runner") {
      expect(args).toEqual({ activeUser: expect.any(Number) })
      return runner
    }
    if (name === "save_runner_settings" || name === "save_runner_catalog")
      return save(args.change)
    if (name === "save_launch_options") return write(args)
    if (name === "runner_history") return history(args)
    throw new Error(name)
  })
  const events = {
    updateRunner: (value: RunnerSnapshot) => {
      runner = value
    },
    updated: vi.fn(),
    synced: vi.fn(),
    notify: vi.fn(),
  }
  let live!: StoreAppSnapshot
  async function reload() {
    editor?.dispose()
    const core = await openCore(
      42,
      appId,
      current,
      true,
      events,
      await readRunner(42),
      shortcut ? shortcutId : undefined,
    )
    editor = core
    core.store.subscribeApp(id, (value) => {
      live = value
    })
    return core
  }
  return {
    id,
    reload,
    save,
    write,
    history,
    events,
    snapshot: () => live,
    runner: () => runner,
    file: () => JSON.parse(runner.settings!),
  }
}

test("Windows migrates direct commands on managed edits, then changes only account settings", async () => {
  const legacy = JSON.stringify({
    ...catalog,
    extra: "keep",
    profiles: {
      7: { state: {}, originalLaunchOptions: original },
      8: { state: { log: true }, originalLaunchOptions: "-other" },
    },
  })
  const composed = original + " -previous"
  localStorage.setItem(key, legacy)
  localStorage.setItem(key + ".applied.7", composed)
  const host = native(composed, null)
  const core = await host.reload()
  await core.flush()
  expect(core.previewSource()).toMatchObject({
    profiles: { 7: { originalLaunchOptions: original } },
  })
  expect(host.save).not.toHaveBeenCalled()
  expect(host.write).not.toHaveBeenCalled()
  expect(host.snapshot().status).toBe("unmanaged")
  expect(await core.store.getManagedCommand()).toBe(windowsCommand)
  core.settings.actions.setAppLaunchOptionState("7", "log", true)
  await core.flush()
  expect(host.save.mock.calls[0][0]).toMatchObject({
    activeUser: 42,
    expectedSettings: null,
    managed: true,
    expectedValue: composed,
    originals: expect.arrayContaining([original]),
  })
  expect(host.write).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      launchOptions: windowsCommand,
      expectedSettings: host.runner().settings,
    }),
  )
  expect(host.file()).toMatchObject({
    extra: "keep",
    profiles: {
      7: { state: { log: true }, originalLaunchOptions: original },
      8: { state: { log: true }, originalLaunchOptions: "-other" },
    },
  })
  expect(localStorage.getItem(key)).toBe(legacy)
  expect(localStorage.getItem(key + ".migrated")).toBe("true")
  const reopened = await host.reload()
  expect(reopened.previewSource()).toMatchObject({
    profiles: { 7: { originalLaunchOptions: original, state: { log: true } } },
  })
  expect(host.snapshot()).toMatchObject({
    status: "managed",
    isExactManagedCommand: true,
  })
  const path = reopened.platform.formatExecutablePath(executable)
  expect(path).toBe('"' + executable + '"')
  reopened.settings.actions.setAppOverrideCommand("7", path)
  reopened.settings.actions.setAppOverrideCommandEnabled("7", true)
  await reopened.flush()
  expect(reopened.previewSource()).toMatchObject({
    profiles: {
      7: {
        overrideCommandEnabled: true,
        overrideCommand: path,
        state: { log: true },
      },
    },
  })
  expect(host.write).toHaveBeenCalledOnce()
  expect(host.file().profiles[7].originalLaunchOptions).toBe(original)
})

test.each([
  " " + windowsCommand,
  windowsCommand + " -arg",
  windowsCommand.replace("run.cmd", "run"),
  String.raw`"%USERPROFILE%\.DLO\Run.CMD" %command%`,
  String.raw`python "D:\Profile\.dlo\run.py" %command%`,
  "~/.dlo/run %command%",
])(
  "Windows does not capture or replace ambiguous launchers: %s",
  async (command) => {
    const host = native(command)
    const core = await host.reload()
    expect(host.snapshot()).toMatchObject({
      status: "unknown",
      isExactManagedCommand: false,
    })
    expect(core.settings.actions.getAppOriginalLaunchOptions("7")).toBe("")
    await expect(
      core.sync.applyManagedCommand(host.snapshot()),
    ).rejects.toThrow("changed")
    core.settings.actions.setAppLaunchOptionState("7", "log", true)
    await expect(core.flush()).rejects.toThrow("safely identify")
    expect(host.write).not.toHaveBeenCalled()
    expect(host.save).not.toHaveBeenCalled()
  },
)

test("Windows blocks recursive originals and active overrides before settings are published", async () => {
  const host = native(windowsCommand)
  const core = await host.reload()
  core.settings.actions.setAppOriginalLaunchOptions("7", windowsCommand)
  await expect(core.flush()).rejects.toThrow("cannot invoke")
  await expect(
    core.settings.update((draft) => {
      draft.profiles[7] = {
        state: {},
        originalLaunchOptions: "",
        overrideCommand: windowsCommand,
        overrideCommandEnabled: true,
      }
    }),
  ).rejects.toThrow("cannot invoke")
  expect(host.save).not.toHaveBeenCalled()
  expect(host.write).not.toHaveBeenCalled()
})

test("Windows refuses a mismatched account, divergent migration or stale local settings", async () => {
  const host = native(original)
  await expect(readRunner(43)).rejects.toThrow("Library changed")
  await expect(
    openCatalog(43, true, host.events, host.runner()),
  ).rejects.toThrow("Library changed")
  await expect(
    openCore(43, 7, original, true, host.events, host.runner()),
  ).rejects.toThrow("Library changed")
  localStorage.setItem(key, JSON.stringify({ launchOptions: [] }))
  await expect(host.reload()).rejects.toThrow("different libraries")
  localStorage.removeItem(key)
  const core = await host.reload()
  localStorage.setItem(key, JSON.stringify({ launchOptions: [] }))
  core.settings.actions.setAppLaunchOptionState("7", "log", true)
  await expect(core.flush()).rejects.toThrow("Library changed")
  expect(host.save).not.toHaveBeenCalled()
  expect(host.write).not.toHaveBeenCalled()
})

test("Windows migrates this account into an existing shared catalog and rejects conflicting profiles", async () => {
  const profile = { originalLaunchOptions: "-other", state: { log: true } }
  const local = JSON.stringify({
    launchOptions: [{ on: "-log", name: "Log", id: "log" }],
    profiles: { 8: profile },
  })
  localStorage.setItem(key, local)
  const host = native(original, { ...catalog, extra: "shared" })
  const core = await host.reload()
  expect(host.save).not.toHaveBeenCalled()
  core.settings.actions.setAppLaunchOptionState("7", "log", true)
  await core.flush()
  expect(host.file()).toMatchObject({
    extra: "shared",
    profiles: { 8: profile },
  })
  expect(host.save.mock.calls[0][0].expectedSettings).toBe(
    JSON.stringify({ ...catalog, extra: "shared" }),
  )
  expect(localStorage.getItem(key + ".migrated")).toBe("true")
  localStorage.removeItem(key + ".migrated")
  localStorage.setItem(
    key,
    JSON.stringify({
      ...catalog,
      profiles: { 8: { ...profile, originalLaunchOptions: "-different" } },
    }),
  )
  await expect(host.reload()).rejects.toThrow(
    String.raw`\.dlo\stores\steam\42\settings.json`,
  )
})

test("Windows keeps the last verified command after a failed save or stale write", async () => {
  const host = native(original)
  const core = await host.reload()
  host.save.mockRejectedValueOnce(new Error("Launcher unavailable"))
  await expect(core.sync.applyManagedCommand(host.snapshot())).rejects.toThrow(
    "Launcher unavailable",
  )
  expect(host.write).not.toHaveBeenCalled()
  host.write.mockRejectedValueOnce(new Error("Settings changed"))
  await expect(core.sync.applyManagedCommand(host.snapshot())).rejects.toThrow(
    "Settings changed",
  )
  expect(host.snapshot().currentCommand).toBe(original)
  expect(host.file().profiles[7].originalLaunchOptions).toBe(original)
  await core.sync.applyManagedCommand(host.snapshot())
  expect(host.snapshot().currentCommand).toBe(windowsCommand)
})

test("Windows shortcut browser simulation previews the same direct arguments as Apply", async () => {
  const raw = String.raw`"%command%" -data "C:\Game Data\資料" %command%`
  const expected = String.raw`-data "C:\Game Data\資料" -log`
  const save = vi
    .spyOn(steam, "saveOptions")
    .mockImplementation(async (appId, _, savedValue) => ({
      appId,
      savedValue,
      message: "",
    }))
  localStorage.setItem(key, JSON.stringify(catalog))
  const core = await openCore(
    42,
    shortcutApp,
    raw,
    true,
    { updated: vi.fn(), synced: vi.fn(), notify: vi.fn() },
    undefined,
    shortcutId,
  )
  editor = core
  const id = String(shortcutApp)
  let live!: StoreAppSnapshot
  core.store.subscribeApp(id, (value) => {
    live = value
  })
  core.settings.actions.setAppLaunchOptionState(id, "log", true)
  await core.flush()
  expect(save).not.toHaveBeenCalled()
  expect(core.previewSource()).toBe(expected)
  await core.sync.applyManagedCommand(live)
  expect(save).toHaveBeenCalledExactlyOnceWith(
    shortcutApp,
    42,
    expected,
    raw,
    undefined,
    shortcutId,
  )
  expect((await core.platform.listBackups(id))[0].command).toBe(raw)
  await core.sync.revertToOriginal(live)
  await core.flush()
  expect(live.currentCommand).toBe(raw)
})

test("Windows shortcuts share settings and backups but only write verified direct commands", async () => {
  const args = String.raw`"C:\Game Data\O'Brien" -opt`
  const host = native(args, catalog, true)
  const core = await host.reload()
  const { id } = host
  expect(await core.store.getManagedCommand()).toBeNull()
  core.settings.actions.setAppLaunchOptionState(id, "log", true)
  await core.flush()
  expect(host.write).not.toHaveBeenCalled()
  expect(host.file().profiles[id].originalLaunchOptions).toBe(args)
  const local = { id: "local", date: "2025-01-01", command: "-local" }
  const remote = { id: "native.txt", date: "2026-01-01", command: "-native" }
  localStorage.setItem(key + ".backups." + id, JSON.stringify([local]))
  host.history.mockResolvedValueOnce([remote])
  expect(await core.platform.listBackups(id)).toEqual([remote, local])
  await core.platform.deleteBackup(id, remote.id)
  expect(host.history).toHaveBeenLastCalledWith({
    appId: shortcutApp,
    activeUser: 42,
    shortcutId,
    operation: { action: "delete", id: remote.id },
  })
  await core.sync.applyManagedCommand(host.snapshot())
  expect(host.save.mock.lastCall![0]).toMatchObject({
    managed: false,
    shortcutId,
  })
  expect(host.write.mock.calls[0][0].launchOptions).toBe(args + " -log")
  expect(host.snapshot().status).toBe("managed")
  expect(host.runner().ready).toBe(false)
  const reopened = await host.reload()
  expect(reopened.settings.actions.getAppOriginalLaunchOptions(id)).toBe(args)
  await reopened.sync.revertToOriginal(host.snapshot())
  await reopened.flush()
  expect(host.snapshot().currentCommand).toBe(args)
  expect(host.file().profiles[id].originalLaunchOptions).toBe("")
  await reopened.sync.applyManagedCommand(host.snapshot())
  expect(host.snapshot().currentCommand).toBe(args + " -log")
  reopened.preferences.setState((draft) => {
    draft.autoManageByScope["steam-non-steam"] = true
  })
  await reopened.flush()
  reopened.settings.actions.setAppLaunchOptionState(id, "log", false)
  await reopened.flush()
  expect(host.write.mock.lastCall![0].launchOptions).toBe(args)
  expect(host.save.mock.calls.every(([change]) => !change.managed)).toBe(true)
  expect(
    host.write.mock.calls.every(
      ([change]) => change.launchOptions !== windowsCommand,
    ),
  ).toBe(true)
})

test("Windows shortcut Apply strips the option placeholder and keeps executable overrides", async () => {
  const args = String.raw`"C:\Game Data\資料" -profile "A B"`
  const host = native(
    args,
    {
      profiles: {},
      launchOptions: [{ id: "log", name: "Log", on: '"%command%" -log' }],
    },
    true,
  )
  const core = await host.reload()
  core.settings.actions.setAppLaunchOptionState(host.id, "log", true)
  await core.flush()
  expect(host.write).not.toHaveBeenCalled()
  await core.sync.applyManagedCommand(host.snapshot())
  const direct = args + " -log"
  expect(host.snapshot().currentCommand).toBe(direct)
  expect(core.previewSource()).toBe(direct)
  const reopened = await host.reload()
  expect(host.write).toHaveBeenCalledOnce()
  expect(reopened.settings.actions.getAppOriginalLaunchOptions(host.id)).toBe(
    args,
  )
  const path = reopened.platform.formatExecutablePath(executable)
  reopened.settings.actions.setAppOverrideCommand(host.id, path)
  reopened.settings.actions.setAppOverrideCommandEnabled(host.id, true)
  await reopened.flush()
  expect(host.write).toHaveBeenCalledOnce()
  expect(reopened.previewSource()).toBe(path + " " + args + " -log")
  await reopened.sync.applyManagedCommand(host.snapshot())
  expect(host.snapshot().currentCommand).toBe(path + " " + args + " -log")
  await reopened.sync.revertToOriginal(host.snapshot())
  await reopened.flush()
  expect(host.snapshot().currentCommand).toBe(args)
})

test("Windows shortcut strips markers on automatic edits and restores exact Original after reopening", async () => {
  const raw = '  "%command%" -name "資料 café" %command%  '
  const host = native(raw, catalog, true)
  const core = await host.reload()
  await core.flush()
  const { id } = host
  expect(core.previewSource()).toBe('-name "資料 café"')
  expect(host.write).not.toHaveBeenCalled()
  expect(host.save).not.toHaveBeenCalled()
  core.preferences.setState((draft) => {
    draft.autoManageByScope["steam-non-steam"] = true
  })
  await core.flush()
  expect(host.save.mock.calls[0][0].originals).toContain(raw)
  expect(host.snapshot().currentCommand).toBe(core.previewSource())
  core.settings.actions.setAppLaunchOptionState(id, "log", true)
  await core.flush()
  expect(host.snapshot().currentCommand).toBe('-name "資料 café" -log')
  expect(core.previewSource()).toBe(host.snapshot().currentCommand)
  expect(host.file().profiles[id].originalLaunchOptions).toBe(raw)
  const reopened = await host.reload()
  expect(host.write).toHaveBeenCalledTimes(2)
  expect(host.snapshot().status).toBe("managed")
  reopened.preferences.setState((draft) => {
    draft.autoManageByScope["steam-non-steam"] = false
  })
  await reopened.flush()
  await reopened.sync.revertToOriginal(host.snapshot())
  await reopened.flush()
  expect(host.snapshot().currentCommand).toBe(raw)
  expect(host.snapshot().status).toBe("unmanaged")
  expect(reopened.previewSource()).toBe('-name "資料 café" -log')
  await reopened.sync.applyManagedCommand(host.snapshot())
  expect(host.snapshot().currentCommand).toBe('-name "資料 café" -log')
  expect(host.file().profiles[id].originalLaunchOptions).toBe(raw)
})

test("Windows shortcut upgrade recognizes the previous composition without recapturing arguments", async () => {
  const host = native(
    "%command% -old -log",
    {
      profiles: {
        [shortcutApp]: { state: { log: true }, originalLaunchOptions: "-old" },
      },
      launchOptions: [{ id: "log", name: "Log", on: '"%command%" -log' }],
    },
    true,
  )
  localStorage.setItem(
    "dlo.desktop.preferences",
    JSON.stringify({
      autoManageByScope: { "steam-non-steam": true },
    }),
  )
  const core = await host.reload()
  await core.flush()
  expect(host.write).not.toHaveBeenCalled()
  expect(core.previewSource()).toBe("-old -log")
  await core.sync.applyManagedCommand(host.snapshot())
  expect(host.write.mock.calls[0][0].launchOptions).toBe("-old -log")
  expect(host.file().profiles[host.id].originalLaunchOptions).toBe("-old")
  const reopened = await host.reload()
  expect(host.snapshot().status).toBe("managed")
  reopened.settings.actions.setAppOverrideCommand(host.id, "disabled")
  await reopened.flush()
  expect(host.write).toHaveBeenCalledOnce()
})

test("Windows shortcut placeholder-only option does not offer Apply again after confirmation", async () => {
  const host = native(
    "-old",
    {
      profiles: {},
      launchOptions: [{ id: "marker", name: "Marker", on: "%command%" }],
    },
    true,
  )
  const core = await host.reload()
  core.settings.actions.setAppLaunchOptionState(host.id, "marker", true)
  await core.flush()
  await core.sync.applyManagedCommand(host.snapshot())
  expect(host.snapshot()).toMatchObject({
    status: "managed",
    currentCommand: "-old",
  })
  await host.reload()
  expect(host.snapshot().status).toBe("managed")
  expect(host.write).not.toHaveBeenCalled()
})

test("Windows shortcut Reset clears only the verified direct command with empty Original", async () => {
  const host = native("", catalog, true)
  const core = await host.reload()
  core.settings.actions.setAppLaunchOptionState(host.id, "log", true)
  await core.flush()
  await core.sync.applyManagedCommand(host.snapshot())
  expect(host.snapshot().currentCommand).toBe("-log")
  const reopened = await host.reload()
  expect(host.write).toHaveBeenCalledOnce()
  expect(host.file().profiles[host.id].originalLaunchOptions).toBe("")
  await reopened.sync.resetToEmpty(host.snapshot())
  await reopened.flush()
  expect(host.snapshot().currentCommand).toBe("")
  expect(host.write.mock.lastCall![0]).toMatchObject({
    expectedValue: "-log",
    shortcutId,
    launchOptions: "",
  })
})

test("Windows shortcut settings survive a failed verified direct write", async () => {
  const host = native("-old", catalog, true)
  const core = await host.reload()
  const path = core.platform.formatExecutablePath(executable)
  core.settings.actions.setAppOverrideCommand(host.id, path)
  core.settings.actions.setAppOverrideCommandEnabled(host.id, true)
  await core.flush()
  host.write.mockRejectedValueOnce(new Error("Shortcut changed"))
  await expect(core.sync.applyManagedCommand(host.snapshot())).rejects.toThrow(
    "Shortcut changed",
  )
  expect(host.snapshot().currentCommand).toBe("-old")
  expect(host.file().profiles[host.id].overrideCommand).toBe(path)
  expect(localStorage.getItem(key + ".applied." + host.id)).toBeNull()
  const reopened = await host.reload()
  await reopened.sync.applyManagedCommand(host.snapshot())
  expect(host.snapshot().currentCommand).toBe(path + " -old")
})

test("Windows legacy detection keeps backslashes, quoted arguments and case-insensitive variable merges", async () => {
  const host = native(
    'Mode=base "%command%" -path "C:\\Game Data\\\\" -label "A \\"B\\""',
    {
      profiles: {},
      launchOptions: [{ id: "log", on: "mode=test %command% -log" }],
      environmentVariableMerges: [{ id: "mode", name: "Mode", delimiter: ";" }],
    },
  )
  const core = await host.reload()
  core.settings.actions.setAppLaunchOptionState("7", "log", true)
  await core.flush()
  expect(
    matchesWindowsDirectCommand(
      core.settings.store.state,
      "7",
      'MODE=base;test %command% -path "C:\\Game Data\\\\" -label "A \\"B\\"" -log',
    ),
  ).toBe(true)
  expect(host.snapshot().currentCommand).toBe(windowsCommand)
})

test("catalog migration and Apply never capture a previous composition as empty Original", async () => {
  localStorage.setItem(
    key,
    JSON.stringify({
      ...catalog,
      profiles: { 7: { state: { log: true }, originalLaunchOptions: "" } },
    }),
  )
  const host = native("-log", null)
  const manager = await openCatalog(42, true, host.events, host.runner())
  await manager.settings.update((draft) => {
    draft.launchOptions[0].on = "-new"
  })
  await manager.flush()
  manager.dispose()
  expect(host.save.mock.calls[0][0]).toMatchObject({
    activeUser: 42,
    expectedSettings: null,
  })
  expect(host.write).not.toHaveBeenCalled()
  const core = await host.reload()
  expect(core.previewSource()).toMatchObject({
    launchOptions: [{ on: "-new" }],
    profiles: { 7: { originalLaunchOptions: "", state: { log: true } } },
  })
  await core.sync.applyManagedCommand(host.snapshot())
  expect(host.file().profiles[7].originalLaunchOptions).toBe("")
  expect(host.write.mock.calls[0][0].launchOptions).toBe(windowsCommand)
  await expect(core.sync.resetToEmpty(host.snapshot())).rejects.toThrow()
  core.settings.actions.setAppDisableAutoManageLaunchOptions("7", true)
  await core.flush()
  await core.sync.resetToEmpty(host.snapshot())
  await core.flush()
  expect(host.snapshot().currentCommand).toBe("")
})

test("disabled Windows management permits one-time Apply, Revert and re-Apply", async () => {
  const host = native(original)
  const core = await host.reload()
  core.settings.actions.setAppDisableAutoManageLaunchOptions("7", true)
  await core.flush()
  core.settings.actions.setAppLaunchOptionState("7", "log", true)
  await core.flush()
  expect(host.save.mock.lastCall![0].managed).toBe(false)
  expect(host.write).not.toHaveBeenCalled()
  const reviewed = host.snapshot()
  host.history.mockRejectedValueOnce(new Error("Backup unavailable"))
  await expect(core.sync.applyManagedCommand(reviewed)).rejects.toThrow(
    "Backup unavailable",
  )
  expect(host.write).not.toHaveBeenCalled()
  await core.sync.applyManagedCommand(reviewed)
  await expect(core.sync.applyManagedCommand(reviewed)).rejects.toThrow(
    "changed",
  )
  expect(host.save.mock.lastCall![0].managed).toBe(true)
  expect(host.snapshot().currentCommand).toBe(windowsCommand)
  expect(core.previewSource()).toMatchObject({
    profiles: { 7: { originalLaunchOptions: original, state: { log: true } } },
  })
  expect(host.file().profiles[7].disableAutoManageLaunchOptions).toBe(true)
  await core.sync.revertToOriginal(host.snapshot())
  await core.flush()
  expect(host.snapshot().currentCommand).toBe(original)
  expect(host.file().profiles[7].originalLaunchOptions).toBe("")
  const reopened = await host.reload()
  await reopened.sync.applyManagedCommand(host.snapshot())
  expect(host.file().profiles[7].originalLaunchOptions).toBe(original)
})
