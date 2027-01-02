import { clearMocks, mockIPC } from "@tauri-apps/api/mocks"
import type { StoreAppSnapshot } from "launch-options-core/adapters"
import { afterEach, expect, test, vi } from "vitest"
import {
  openCatalog,
  openCore,
  optionCounts,
  type DesktopCore,
} from "./desktop-core"
import { readRunner, runnerLibrary, type RunnerSnapshot } from "./runner"

const command = "~/.dlo/run %command%"
const key = "dlo.desktop.steam.42"
const catalog = {
  launchOptions: [
    { id: "test", name: "Test", on: "-test" },
    { id: "global", name: "Log", on: "LOG=1 %command%", enableGlobally: true },
  ],
  profiles: {
    "12": { state: { test: true }, originalLaunchOptions: "-other" },
  },
  extra: "preserve",
}
let session: DesktopCore | undefined
afterEach(() => {
  session?.dispose()
  localStorage.clear()
  clearMocks()
})

test("Linux accepts only matching account snapshots or legacy Linux with a valid library account", async () => {
  const legacy = { home: "/home/test", settings: null, ready: true }
  const snapshot = { ...legacy, activeUser: 42 }
  mockIPC(async () => snapshot)
  expect(await readRunner(42)).toEqual(snapshot)
  await expect(readRunner(43)).rejects.toThrow("Library changed")
  expect(runnerLibrary(legacy, 42).command).toBe(command)
  for (const id of [0, -1, 0x100000000, 1.5]) {
    expect(() => runnerLibrary(legacy, id)).toThrow("Library changed")
    expect(() => runnerLibrary({ ...legacy, activeUser: id }, id)).toThrow(
      "Library changed",
    )
  }
})

test("a shared catalog accepts matching account-local migration without leaking other profiles or overwriting newer edits", async () => {
  const snapshot = {
    home: "/home/test",
    ready: true,
    settings: JSON.stringify({ ...catalog, profiles: {} }),
  }
  localStorage.setItem(key, JSON.stringify(catalog))
  const save = vi.fn()
  mockIPC(save)
  const account = runnerLibrary({ ...snapshot, activeUser: 42 }, 42)
  expect(account.settings.profiles).toEqual(catalog.profiles)
  expect(
    runnerLibrary({ ...snapshot, activeUser: 43 }, 43).settings.profiles,
  ).toEqual({})
  expect(save).not.toHaveBeenCalled()
  localStorage.setItem(key, "{}")
  await expect(account.saveCatalog(account.settings)).rejects.toThrow(
    "Library changed",
  )
  expect(save).not.toHaveBeenCalled()
  expect(localStorage.getItem(key + ".migrated")).toBeNull()
})

async function setup(
  current: string,
  file: object | null = catalog,
  error?: string,
) {
  let runner: RunnerSnapshot = {
    home: "/home/test",
    settings: file && JSON.stringify(file),
    ready: false,
    warning: "Launcher unavailable",
  }
  const notify = vi.fn()
  const apply = vi.fn()
  const save = vi.fn()
  mockIPC(async (name, payload) => {
    const data = payload as Record<string, any>
    if (name === "read_runner") return runner
    if (name === "save_runner_settings") {
      save(data.change)
      if (error) throw new Error(error)
      return
    }
    if (name === "save_launch_options") {
      apply(data)
      return { appId: data.appId, savedValue: data.launchOptions }
    }
    if (name === "runner_history") return []
    throw new Error(name)
  })
  const core = await openCore(
    42,
    7,
    current,
    true,
    {
      updateRunner: (value) => {
        runner = value
      },
      updated: vi.fn(),
      synced: vi.fn(),
      notify,
    },
    runner,
  )
  session = core
  let snapshot!: StoreAppSnapshot
  core.store.subscribeApp("7", (value) => {
    snapshot = value
  })
  const edit = async () => {
    core.settings.actions.setAppLaunchOptionState("7", "test", true)
    await core.flush()
  }
  return {
    core,
    apply,
    save,
    notify,
    edit,
    snapshot: () => snapshot,
    file: () => JSON.parse(runner.settings!),
    runner: () => runner,
  }
}

test.each(["catalog", "profile"])(
  "%s verifies a committed journal after a failed save and uses it for the next edit",
  async (kind) => {
    let live = {
      home: "/home/test",
      activeUser: 42,
      ready: true,
      settings: JSON.stringify(catalog),
    }
    const events = {
      synced: vi.fn(),
      updated: vi.fn(),
      notify: vi.fn(),
      updateRunner: vi.fn(),
    }
    const save =
      kind === "catalog" ? "save_runner_catalog" : "save_runner_settings"
    const calls: string[] = []
    mockIPC(async (name, payload) => {
      calls.push(name)
      if (name === "read_runner") {
        expect(payload).toEqual({ activeUser: 42 })
        return live
      }
      expect(name).toBe(save)
      const { change } = payload as {
        change: { expectedSettings: string; settings: string }
      }
      expect(change.expectedSettings).toBe(live.settings)
      const entries = Object.entries(JSON.parse(change.settings)).reverse()
      live = { ...live, settings: JSON.stringify(Object.fromEntries(entries)) }
      if (calls.length === 1) throw new Error("Directory sync failed")
      return
    })
    const profile =
      kind === "profile"
        ? await openCore(42, 7, command, true, events, live)
        : undefined
    const editor = profile ?? (await openCatalog(42, true, events, live))
    try {
      const rename = (name: string) =>
        editor.settings.update((draft) => {
          draft.launchOptions[0].name = name
        })
      if (profile) {
        profile.editOriginal!("-published")
        await expect(editor.settings.flush()).rejects.toThrow("durability")
        expect(profile.rejectedOriginal).toBeUndefined()
        expect(editor.settings.actions.getAppOriginalLaunchOptions("7")).toBe(
          "-published",
        )
      } else {
        await expect(rename("Published")).rejects.toThrow("durability")
        expect(editor.settings.store.state.launchOptions[0].name).toBe(
          "Published",
        )
      }
      expect(calls).toEqual([save, "read_runner"])
      expect(events.updateRunner).toHaveBeenLastCalledWith(live)
      await rename("Second")
      await editor.flush()
      expect(calls).toEqual([save, "read_runner", save])
      expect(JSON.parse(live.settings).launchOptions[0].name).toBe("Second")
    } finally {
      editor.dispose()
    }
  },
)

test("a competing catalog remains outside the retry snapshot after a failed save", async () => {
  const live = {
    home: "/fixture",
    activeUser: 42,
    ready: true,
    settings: JSON.stringify(catalog),
  }
  const shared = runnerLibrary(live, 42)
  mockIPC(async (name) => {
    if (name === "read_runner")
      return {
        ...live,
        settings: JSON.stringify({ ...shared.settings, extra: "different" }),
      }
    throw new Error("Stale settings")
  })
  await expect(shared.saveCatalog(shared.settings)).rejects.toThrow(
    "Stale settings",
  )
  expect(await shared.recover()).toBeUndefined()
  expect(shared.snapshot()).toBe(live)
})

test("a failed backup preserves the last verified Original on disk and the replacement draft for retry", async () => {
  const live = {
    home: "/home/test",
    activeUser: 42,
    ready: true,
    settings: JSON.stringify({
      ...catalog,
      profiles: { 7: { originalLaunchOptions: "-A" } },
    }),
  }
  const events = { updated: vi.fn(), synced: vi.fn(), notify: vi.fn() }
  const history: string[] = []
  let blocked = false
  const backup = (value: string) => {
    if (blocked && value === "-B") throw new Error("Backup failed")
    history.push(value)
  }
  mockIPC(async (name, payload) => {
    if (name === "read_runner") return { ...live }
    if (name === "runner_history") {
      const { operation } = payload as { operation: { command: string } }
      if (operation.command) backup(operation.command)
      return []
    }
    expect(name).toBe("save_runner_settings")
    const { change } = payload as {
      change: {
        expectedSettings: string
        settings: string
        originals: string[]
      }
    }
    expect(change.expectedSettings).toBe(live.settings)
    change.originals.forEach(backup)
    live.settings = change.settings
    return
  })
  const open = () => openCore(42, 7, command, true, events, { ...live })
  session = await open()
  // Consume the initial migration backups before editing Original.
  session.settings.actions.setAppLaunchOptionState("7", "test", true)
  await session.flush()
  session.editOriginal!("-B")
  await session.flush()
  expect(history).not.toContain("-B")
  blocked = true
  session.editOriginal!("-C")
  await expect(session.flush()).rejects.toThrow("Backup failed")
  const reopened = await open()
  try {
    expect(reopened.settings.actions.getAppOriginalLaunchOptions("7")).toBe(
      "-B",
    )
  } finally {
    reopened.dispose()
  }
  expect(session.rejectedOriginal).toBe("-C")
  blocked = false
  session.retryOriginal()
  await session.flush()
  expect(history.filter((value) => value === "-B")).toHaveLength(1)
  expect(JSON.parse(live.settings).profiles[7].originalLaunchOptions).toBe("-C")
  expect(session.rejectedOriginal).toBeUndefined()
  expect(events.updated).not.toHaveBeenCalled()
})

test("opening a Linux core for inspection is read-only and an edit saves the shared profile before applying the exact runner", async () => {
  const { core, save, apply, edit, file, runner, snapshot } =
    await setup("-old")
  await core.flush()
  expect(core.previewSource()).toMatchObject({
    profiles: { "7": { originalLaunchOptions: "-old" } },
    launchOptions: catalog.launchOptions,
  })
  expect(snapshot().currentCommand).toBe("-old")
  expect(save).not.toHaveBeenCalled()
  expect(apply).not.toHaveBeenCalled()
  await edit()
  expect(runner().warning).toBeUndefined()
  expect(save.mock.invocationCallOrder[0]).toBeLessThan(
    apply.mock.invocationCallOrder[0],
  )
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      appId: 7,
      activeUser: 42,
      expectedValue: "-old",
      expectedSettings: JSON.stringify(catalog),
      managed: true,
      originals: ["-old"],
    }),
  )
  expect(apply).toHaveBeenCalledWith({
    appId: 7,
    activeUser: 42,
    expectedValue: "-old",
    launchOptions: command,
    expectedSettings: runner().settings,
  })
  expect(core.previewSource()).toMatchObject({
    profiles: { "7": { originalLaunchOptions: "-old", state: { test: true } } },
  })
  expect(file().profiles["7"]).toEqual({
    originalLaunchOptions: "-old",
    state: { test: true },
  })
  expect(file().profiles["12"]).toEqual(catalog.profiles["12"])
  expect(file().extra).toBe("preserve")
  expect(snapshot()).toMatchObject({
    status: "managed",
    currentCommand: command,
    isExactManagedCommand: true,
  })
  const app = {
    appId: 7,
    name: "Game",
    installDir: "",
    libraryPath: "",
    sizeOnDisk: 0,
    lastPlayed: 0,
    isRedist: false,
    launchOptions: command,
  }
  expect(optionCounts(42, [app], runner()).get(7)).toBe(3)
  core.settings.actions.setAppLaunchOptionState("7", "test", false)
  await core.flush()
  expect(save.mock.lastCall![0].expectedValue).toBe(command)
  expect(apply).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem(key)).toBeNull()
})

test("only resets an exact managed Steam value after opting out and with no Original", async () => {
  const { core, snapshot, save, apply, runner } = await setup(command)
  expect(core.previewSource()).toBe(core.settings.store.state)
  await expect(core.sync.resetToEmpty(snapshot())).rejects.toThrow()
  core.settings.actions.setAppDisableAutoManageLaunchOptions("7", true)
  await core.flush()
  expect(save.mock.lastCall![0].managed).toBe(false)
  expect(runner().warning).toBe("Launcher unavailable")
  expect(apply).not.toHaveBeenCalled()
  expect(core.previewSource()).toBe(core.settings.store.state)
  await core.sync.resetToEmpty(snapshot())
  await core.flush()
  expect(apply).toHaveBeenCalledWith(
    expect.objectContaining({ launchOptions: "", expectedValue: command }),
  )
  expect(snapshot().status).toBe("unmanaged")
  expect(core.previewSource()).toBe("")
})

test("Linux tracks an optimistic opt-in immediately and releases it on disposal", async () => {
  const { core, apply } = await setup("", {
    profiles: { "7": { disableAutoManageLaunchOptions: true } },
  })
  core.settings.actions.setAppDisableAutoManageLaunchOptions("7", false)
  expect(core.sync.isAutomaticApplyPending("7")).toBe(true)
  core.dispose()
  expect(core.sync.isAutomaticApplyPending("7")).toBe(false)
  await expect(core.settings.flush()).rejects.toThrow("disposed")
  expect(core.sync.isAutomaticApplyPending("7")).toBe(false)
  expect(apply).not.toHaveBeenCalled()
})

test("reverts the saved Original without losing profile state or capturing the runner", async () => {
  const { core, snapshot, apply, file } = await setup(command, {
    ...catalog,
    profiles: {
      "7": {
        originalLaunchOptions: "-original",
        state: { test: true },
        disableAutoManageLaunchOptions: true,
      },
    },
  })
  await expect(core.sync.resetToEmpty(snapshot())).rejects.toThrow()
  await core.sync.revertToOriginal(snapshot())
  await core.flush()
  expect(apply).toHaveBeenCalledWith(
    expect.objectContaining({
      launchOptions: "-original",
      expectedValue: command,
    }),
  )
  expect(file().profiles["7"]).toEqual({
    originalLaunchOptions: "",
    state: { test: true },
    disableAutoManageLaunchOptions: true,
  })
  core.settings.actions.setAppDisableAutoManageLaunchOptions("7", false)
  await core.flush()
  expect(file().profiles["7"].originalLaunchOptions).toBe("-original")
  expect(apply).toHaveBeenLastCalledWith(
    expect.objectContaining({
      expectedValue: "-original",
      launchOptions: command,
    }),
  )
})

test.each(["mangohud " + command, "/home/test/.dlo/run %command%"])(
  "leaves supported wrappers intact: %s",
  async (value) => {
    const { core, edit, snapshot, apply, file } = await setup(value)
    expect(snapshot()).toMatchObject({
      status: "managed",
      isExactManagedCommand: false,
    })
    await edit()
    expect(file().profiles["7"].originalLaunchOptions).toBe("")
    core.settings.actions.setAppDisableAutoManageLaunchOptions("7", true)
    await core.flush()
    await expect(core.sync.resetToEmpty(snapshot())).rejects.toThrow()
    expect(apply).not.toHaveBeenCalled()
  },
)

test("refuses ambiguous launcher invocations without capturing or replacing them", async () => {
  const { snapshot, save, apply, edit } = await setup(
    '"$HOME"/.dlo/run %command%',
  )
  expect(snapshot().status).toBe("unknown")
  await expect(edit()).rejects.toThrow(/safely identify/)
  expect(save).not.toHaveBeenCalled()
  expect(apply).not.toHaveBeenCalled()
})

test("keeps last applied legacy command distinct from Original when moving desktop settings on edit", async () => {
  const legacy = JSON.stringify({
    ...catalog,
    profiles: { "7": { state: {}, originalLaunchOptions: "-saved" } },
  })
  localStorage.setItem(key, legacy)
  localStorage.setItem(key + ".applied.7", "LOG=0 %command% -saved")
  const { core, edit, file, save } = await setup("LOG=0 %command% -saved", null)
  expect(core.previewSource()).toMatchObject({
    profiles: { "7": { originalLaunchOptions: "-saved" } },
  })
  expect(save).not.toHaveBeenCalled()
  await edit()
  expect(file().profiles["7"].originalLaunchOptions).toBe("-saved")
  expect(localStorage.getItem(key)).toBe(legacy)
  expect(localStorage.getItem(key + ".migrated")).toBe("true")
})

test("does not overwrite different libraries or malformed settings", async () => {
  localStorage.setItem(
    key,
    JSON.stringify({ profiles: { "7": { originalLaunchOptions: "-old" } } }),
  )
  await expect(setup(command)).rejects.toThrow(/different libraries/)
  localStorage.clear()
  await expect(setup(command, { profiles: null })).rejects.toThrow(/Invalid/)
})

const recipe = "~/.dlor/run example tool -- %command%"

test("checks Flatpak recipe access only for the effective managed command", async () => {
  const { core, save, edit } = await setup("", {
    launchOptions: [
      { id: "test", name: "Test", on: recipe },
      {
        id: "preset",
        name: "Preset",
        requireExplicitSelection: true,
        off: recipe,
      },
    ],
    profiles: { "12": { state: { test: true } } },
  })
  const needsRunner = () => save.mock.lastCall![0].needsRecipeRunner
  await edit()
  expect(needsRunner()).toBe(true)
  core.settings.actions.setAppLaunchOptionState("7", "test", false)
  await core.flush()
  expect(needsRunner()).toBe(false)
  core.settings.actions.setAppLaunchOptionState("7", "preset", false)
  await core.flush()
  expect(needsRunner()).toBe(true)
  core.settings.actions.setAppDisableAutoManageLaunchOptions("7", true)
  await core.flush()
  expect(save.mock.lastCall![0]).toMatchObject({
    managed: false,
    needsRecipeRunner: false,
  })
})

test.each([
  ['"/home/test/.dlor/run" example tool -- %command%', true],
  ["'~/.dlor/run' example tool -- %command%", true],
  ['"$HOME"/.dlor/run example tool -- %command%', true],
  ["~/.dlor/run.bak example tool -- %command%", false],
  ["%command% --log ~/.dlor/run", false],
] as const)(
  "checks the active override %s on manual Apply",
  async (overrideCommand, required) => {
    const { core, save, snapshot } = await setup("", {
      profiles: { "7": { overrideCommand, overrideCommandEnabled: true } },
    })
    await core.sync.applyManagedCommand(snapshot())
    expect(save.mock.lastCall![0]).toMatchObject({
      managed: true,
      needsRecipeRunner: required,
    })
  },
)

test("refuses Steam writes when the native settings, runtime or account checks fail", async () => {
  const { edit, apply, notify } = await setup(
    "",
    catalog,
    "Flatpak Steam needs a restart to access ~/.dlo. Fully exit and restart Steam, then retry.",
  )
  await expect(edit()).rejects.toThrow(/Flatpak/)
  expect(apply).not.toHaveBeenCalled()
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ tone: "error" }),
  )
})

test("manual Apply prepares an unmanaged Linux app without enabling automatic management", async () => {
  const { core, snapshot, save, apply, file } = await setup("-old")
  core.settings.actions.setAppDisableAutoManageLaunchOptions("7", true)
  await core.flush()
  expect(apply).not.toHaveBeenCalled()
  const reviewed = snapshot()
  await core.sync.applyManagedCommand(reviewed)
  expect(save.mock.lastCall![0]).toMatchObject({
    managed: true,
    expectedValue: "-old",
  })
  expect(file().profiles["7"]).toMatchObject({
    originalLaunchOptions: "-old",
    disableAutoManageLaunchOptions: true,
  })
  expect(apply).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ launchOptions: command, expectedValue: "-old" }),
  )
  await expect(core.sync.applyManagedCommand(reviewed)).rejects.toThrow(
    "changed",
  )
  expect(apply).toHaveBeenCalledOnce()
  await core.sync.revertToOriginal(snapshot())
  await core.flush()
  expect(snapshot().currentCommand).toBe("-old")
  await core.sync.applyManagedCommand(snapshot())
  expect(file().profiles["7"].originalLaunchOptions).toBe("-old")
})

test("manual Apply never replaces the live command after a failed Linux preparation", async () => {
  const { core, apply, snapshot, runner } = await setup(
    "-original",
    catalog,
    "Launcher unavailable",
  )
  core.preferences.setState((draft) => {
    draft.autoManageByScope.steam = false
  })
  await core.flush()
  await expect(core.sync.applyManagedCommand(snapshot())).rejects.toThrow(
    "Launcher unavailable",
  )
  expect(apply).not.toHaveBeenCalled()
  expect(snapshot().currentCommand).toBe("-original")
  expect(runner().warning).toBe("Launcher unavailable")
})

test("explicit Apply with auto on rejects a stale second request after one write", async () => {
  const { core, snapshot, save, apply, file } = await setup("-old")
  const reviewed = snapshot()
  await core.flush()
  expect(save).not.toHaveBeenCalled()
  const [first, second] = await Promise.allSettled([
    core.sync.applyManagedCommand(reviewed),
    core.sync.applyManagedCommand(reviewed),
  ])
  expect(first.status).toBe("fulfilled")
  expect(second.status).toBe("rejected")
  await core.flush()
  expect(apply).toHaveBeenCalledOnce()
  expect(save).toHaveBeenCalledOnce()
  expect(file().profiles["7"].originalLaunchOptions).toBe("-old")
})

test("manual Apply preserves an empty saved Original when backup fails", async () => {
  const { core, snapshot, save, apply } = await setup("-new", {
    profiles: {
      7: {
        state: {},
        disableAutoManageLaunchOptions: true,
        originalLaunchOptions: "",
      },
    },
  })
  vi.spyOn(core.settings, "saveBackup").mockRejectedValueOnce(
    new Error("Permission denied"),
  )
  await expect(core.sync.applyManagedCommand(snapshot())).rejects.toThrow(
    "Permission denied",
  )
  expect(save).not.toHaveBeenCalled()
  expect(apply).not.toHaveBeenCalled()
  expect(core.settings.actions.getAppOriginalLaunchOptions("7")).toBe("")
  expect(snapshot().currentCommand).toBe("-new")
})
