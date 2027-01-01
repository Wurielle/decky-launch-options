import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import { readFile } from "node:fs/promises"
import ts from "typescript"
import { createSettingsService } from "launch-options-core/settings-service"
import { createLaunchOptionsSyncService } from "launch-options-core/launch-options-sync-service"
import {
  appLaunchOptionsMachine,
  connect,
} from "launch-options-core/machines/app-launch-options"
import { settle, startMachine } from "launch-options-core/testing/machine"
import {
  applyProfileLaunchOptions,
  restoreAppLaunchOptions,
} from "../src/adapters/decky/steam.ts"

const info = {
  DECKY_USER_HOME: "/home/deck",
  COMMAND: "~/.dlo/run %command%",
  SHORT_SH_COMMAND_PATH: "~/.dlo/run",
  FULL_SH_COMMAND_PATH: "/home/deck/.dlo/run",
}
const fileURL = (name) => new URL(`../${name}`, import.meta.url)
const dataURL = (source) =>
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
let launchOptionsLifecycle,
  fixture,
  actions,
  dloApi,
  sequence = 0

// Load the Decky shell with in-memory Steam and backend I/O.
async function sourceModule(name, imports) {
  let source = ts.transpileModule(await readFile(fileURL(name), "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  for (const [from, to] of Object.entries(imports))
    source = source.replaceAll(`"${from}"`, JSON.stringify(to))
  return dataURL(`${source}\n// fixture ${sequence}`)
}

beforeEach(async () => {
  sequence++
  fixture = {
    settings: {
      profiles: {},
      launchOptions: [],
      environmentVariableMerges: [],
    },
    live: "",
    hasScript: true,
    nonSteam: false,
    shortcutRead: "",
    prefs: {
      autoManageByScope: { steam: true, "steam-non-steam": true },
    },
    writes: [],
    events: [],
    saves: 0,
    unknownApps: new Set(),
  }
  fixture.gate = new Promise((resolve) => {
    fixture.release = resolve
  })
  globalThis.__dloMutationFixture = fixture
  globalThis.window = new EventTarget()
  const listeners = new Set()
  globalThis.SteamClient = {
    Apps: {
      RegisterForAppDetails(appid, callback) {
        listeners.add(callback)
        queueMicrotask(() => {
          // Steam answers an unknown appid with empty details.
          if (fixture.unknownApps.has(appid)) callback({})
          else if (listeners.has(callback))
            callback(
              fixture.nonSteam
                ? {
                    strShortcutExe: "/bin/game",
                    strShortcutLaunchOptions: fixture.live,
                  }
                : { strLaunchOptions: fixture.live },
            )
        })
        return {
          unregister() {
            listeners.delete(callback)
          },
        }
      },
      SetAppLaunchOptions(_appid, value) {
        fixture.writes.push(value)
        fixture.events.push("steam write")
        fixture.live = value
        queueMicrotask(() => {
          for (const cb of listeners)
            cb(
              fixture.nonSteam
                ? {
                    strShortcutExe: "/bin/game",
                    strShortcutLaunchOptions: value,
                  }
                : { strLaunchOptions: value },
            )
        })
      },
    },
  }
  const decky = dataURL(`
    export const FileSelectionType = { FILE: "file" }
    export const openFilePicker = async (...args) => globalThis.__dloMutationFixture.pick(...args)
    export const callable = method => async (...args) => {
      const f=globalThis.__dloMutationFixture;
      f.calls?.push([method, ...args]);
      if(method==='get_logs_directory')return '/logs';
      if(method==='read_log_file')return {path:args[0],content:'log text',truncated:false};
      if(method==='has_shell_script')return f.hasScript;
      if(method==='get_info' && f.infoRequest)return f.infoRequest();
      if(method==='get_info' && f.infoError)throw f.infoError;
      if(method==='get_info')return ${JSON.stringify(info)};
      if(method==='get_settings')return structuredClone(f.settings);
      if(method==='get_shortcut_launch_options')return f.shortcutRead;
      if(method==='set_settings') { f.saves++; f.events.push('save started'); await f.gate; if(f.error)throw f.error; f.settings=structuredClone(args[0]); f.events.push('save completed'); }
    }; // ${sequence}`)
  const api = await sourceModule("src/api.ts", { "@decky/api": decky })
  const platform = await sourceModule("src/adapters/decky/platform.ts", {
    "@decky/api": decky,
    "../../api": api,
    "../../utils/clipboard": fileURL("src/utils/clipboard.ts"),
    "./preferences": fileURL("src/adapters/decky/preferences.ts"),
  })
  const adapters = await sourceModule("src/adapters/decky/index.ts", {
    "./account": fileURL("src/adapters/decky/account.ts"),
    "../../api": api,
    "./platform": platform,
    "./steam": fileURL("src/adapters/decky/steam.ts"),
  })
  fixture.rebind = async () =>
    (await import(adapters + "#account")).createDeckyAdapters()
  fixture.loadStores = async () =>
    import(
      await sourceModule("src/stores.ts", {
        "./adapters/decky": adapters + "#account",
        "./queries/preset-persistence": dataURL(
          "export function createPresetPersistence(){return {}}",
        ),
        "launch-options-core": import.meta.resolve("launch-options-core"),
      })
    )
  const { platformAdapter, storeAdapter } = (
    await import(adapters)
  ).createDeckyAdapters()
  launchOptionsLifecycle = storeAdapter.lifecycle
  fixture.platform = platformAdapter
  fixture.store = storeAdapter
  const settingsService = createSettingsService(platformAdapter)
  fixture.client = settingsService.queryClient
  actions = createLaunchOptionsSyncService(
    storeAdapter,
    settingsService,
    { state: fixture.prefs },
    () => launchOptionsLifecycle.active,
  )
  fixture.services = {
    settings: settingsService,
    sync: actions,
    platform: platformAdapter,
    store: storeAdapter,
    lifecycle: launchOptionsLifecycle,
  }
  dloApi = await import(
    await sourceModule("src/app-launch-options-api.ts", {
      "launch-options-core/shared": import.meta
        .resolve("launch-options-core/shared"),
      "launch-options-core/utils": import.meta
        .resolve("launch-options-core/utils"),
      "./adapters/decky": adapters,
      "launch-options-core/settings/profile-actions": import.meta
        .resolve("launch-options-core/settings/profile-actions"),
    })
  )
})

async function bindAccount(id, backend = id) {
  let current = id
  let change
  SteamClient.WebChat = { GetCurrentUserAccountID: async () => current }
  SteamClient.User = {
    RegisterForCurrentUserChanges: (listener) => {
      change = listener
    },
  }
  fixture.switchUser = (next) => {
    current = next
    change({ strSteamID: String(76561197960265728n + BigInt(next)) })
  }
  fixture.infoRequest = async () => ({ ...info, ACTIVE_USER: backend })
  fixture.calls = []
  return fixture.rebind()
}

test("Decky passes the Steam account to settings, backups and shortcut RPCs", async () => {
  const { platformAdapter: platform } = await bindAccount(42)
  fixture.release()
  await platform.loadSettings()
  await platform.saveSettings(fixture.settings)
  await platform.listBackups("7")
  await platform.saveBackup("7", "-original")
  await platform.deleteBackup("7", "1.txt")
  await platform.deleteAllBackups("7")
  await platform.readShortcut("7")
  assert.deepEqual(fixture.calls, [
    ["get_info"],
    ["get_settings", 42],
    ["set_settings", fixture.settings, 42],
    ["get_original_launch_options_backups", "7", 42],
    ["backup_original_launch_options", "7", "-original", 42],
    ["delete_original_launch_options_backup", "7", "1.txt", 42],
    ["delete_original_launch_options_backups", "7", 42],
    ["get_shortcut_launch_options", "7", 42],
  ])
})

for (const fault of [false, true]) {
  test(`scoped Decky edits retain the full catalog snapshot (sync failure = ${fault})`, async (t) => {
    const { platformAdapter: platform } = await bindAccount(42)
    const settings = createSettingsService(platform)
    t.after(() => settings.dispose())
    fixture.release()
    const legacy = {
      envVariableMerges: [{ name: "FLAGS", delimiter: "" }],
      extra: { nested: [null, "preserve", 2] },
    }
    fixture.settings = {
      ...structuredClone(legacy),
      profiles: {},
      launchOptions: [],
    }
    const save = platform.saveSettings
    platform.saveSettings = async (data) => {
      const previous = fixture.settings
      await save(data)
      // main.py publishes the merged catalog before syncing the directory.
      fixture.settings = { ...previous, ...fixture.settings }
      if (fault && fixture.saves === 1) throw Error("directory sync")
    }
    const loaded = await settings.load()
    const id = loaded.environmentVariableMerges[0].id
    assert.ok(id)
    assert.equal(fixture.saves, 0)
    settings.actions.setAppOriginalLaunchOptions("7", "first")
    if (fault) {
      await assert.rejects(settings.flush(), (error) => {
        assert.match(error.message, /durability could not be confirmed/)
        assert.equal(settings.committedSettings(error), settings.persisted())
        return true
      })
    } else await settings.flush()
    settings.actions.setAppOverrideCommand("7", "second")
    await settings.flush()
    assert.equal(fixture.saves, 2)
    assert.equal(fixture.settings.profiles[7].originalLaunchOptions, "first")
    assert.equal(fixture.settings.profiles[7].overrideCommand, "second")
    assert.equal(fixture.settings.environmentVariableMerges[0].id, id)
    for (const [key, value] of Object.entries(legacy)) {
      assert.deepEqual(fixture.settings[key], value)
      assert.equal(Object.hasOwn(settings.persisted(), key), false)
      for (const [method, data] of fixture.calls)
        if (method === "set_settings")
          assert.equal(Object.hasOwn(data, key), false)
    }
    fixture.settings.extra.nested.push("outside")
    settings.actions.setAppOverrideCommand("7", "stale")
    await assert.rejects(settings.flush(), /changed externally/)
    assert.equal(fixture.saves, 2)
    assert.equal(fixture.settings.profiles[7].overrideCommand, "second")
    assert.deepEqual(fixture.writes, [])
  })
}

test("legacy Decky backends still replace settings without an account argument", async () => {
  const { settings } = fixture.services
  fixture.calls = []
  fixture.release()
  const rule = { id: "flags", name: "FLAGS", delimiter: "" }
  fixture.settings = { envVariableMerges: [rule], extra: "legacy" }
  await settings.load()
  settings.actions.setAppOriginalLaunchOptions("7", "first")
  await settings.flush()
  settings.actions.setAppOverrideCommand("7", "second")
  await settings.flush()
  assert.equal(fixture.saves, 2)
  assert.deepEqual(fixture.settings.environmentVariableMerges, [rule])
  assert.equal(Object.hasOwn(fixture.settings, "envVariableMerges"), false)
  assert.equal(Object.hasOwn(fixture.settings, "extra"), false)
  assert.deepEqual(fixture.settings, settings.persisted())
  for (const [method, ...args] of fixture.calls) {
    if (method === "get_settings") assert.equal(args.length, 0)
    if (method === "set_settings") assert.equal(args.length, 1)
  }
})

test("a backend identity mismatch blocks every account operation before dispatch", async () => {
  const { platformAdapter: platform, storeAdapter: store } = await bindAccount(
    42,
    43,
  )
  await assert.rejects(platform.loadSettings(), /Library changed/)
  await assert.rejects(
    platform.saveSettings(fixture.settings),
    /Library changed/,
  )
  await assert.rejects(platform.deleteAllBackups("7"), /Library changed/)
  assert.equal(
    await store.writeAppCommandIfCurrent(
      "7",
      "",
      info.COMMAND,
      () => true,
      "steam",
    ),
    false,
  )
  assert.deepEqual(fixture.writes, [])
  assert.deepEqual(fixture.calls, [["get_info"]])
  fixture.infoRequest = async () => ({ ...info, ACTIVE_USER: 42 })
  await platform.loadSettings()
  assert.deepEqual(fixture.calls.slice(-2), [
    ["get_info"],
    ["get_settings", 42],
  ])
})

test("missing Steam identity leaves the new backend and Steam untouched", async () => {
  const { platformAdapter: platform } = await bindAccount(0, null)
  await assert.rejects(platform.loadSettings(), /Library changed/)
  assert.deepEqual(fixture.calls, [["get_info"]])
  assert.deepEqual(fixture.writes, [])
})

test("a late current-user callback recovers an unsigned startup and reloads the account opt-outs without saving", async (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () =>
        JSON.stringify({
          showCommands: true,
          autoManageByAccount: {
            "steam.42": { steam: false, "steam-non-steam": true },
          },
        }),
      setItem: () => assert.fail("login must not write preferences"),
    },
  })
  t.after(() => {
    if (descriptor)
      Object.defineProperty(globalThis, "localStorage", descriptor)
    else delete globalThis.localStorage
  })
  await bindAccount(0, null)
  const {
    preferences: preferencesStore,
    settings: settingsService,
    platform,
  } = (await fixture.loadStores()).createPluginServices()
  t.after(() => settingsService.dispose())
  await assert.rejects(settingsService.load(), /Library changed/)
  assert.equal(preferencesStore.state.showCommands, true)
  assert.deepEqual(preferencesStore.state.autoManageByScope, {
    steam: false,
    "steam-non-steam": false,
  })
  fixture.switchUser(42)
  SteamClient.WebChat.GetCurrentUserAccountID = async () => 0
  fixture.infoRequest = async () => ({ ...info, ACTIVE_USER: 42 })
  await settingsService.load()
  assert.equal(platform.account, 42)
  assert.deepEqual(preferencesStore.state.autoManageByScope, {
    steam: false,
    "steam-non-steam": true,
  })
  assert.deepEqual(fixture.calls.at(-1), ["get_settings", 42])
  assert.equal(fixture.saves, 0)
  const reload = await fixture.rebind()
  assert.equal(reload.platformAdapter.account, 42)
  fixture.switchUser(43)
  await assert.rejects(settingsService.load(), /Library changed/)
  assert.equal(platform.account, 42)
})

test("Decky rejects an in-flight reply and a delayed Steam callback across a switch", async () => {
  const { platformAdapter: platform, storeAdapter: store } =
    await bindAccount(42)
  await platform.loadSettings()
  const pending = platform.saveSettings(fixture.settings)
  await waitForSave()
  const writing = store.writeAppCommandIfCurrent(
    "7",
    "",
    info.COMMAND,
    () => true,
    "steam",
  )
  fixture.switchUser(43)
  fixture.switchUser(42)
  fixture.release()
  await assert.rejects(pending, /Library changed/)
  await assert.rejects(platform.saveBackup("7", "old"), /Library changed/)
  assert.equal(await writing, false)
  assert.deepEqual(fixture.writes, [])
})

test("a backend-only account switch blocks stale preference saves", async (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  let saved
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => saved,
      setItem: (_, data) => {
        saved = data
      },
    },
  })
  t.after(() => {
    if (descriptor)
      Object.defineProperty(globalThis, "localStorage", descriptor)
    else delete globalThis.localStorage
  })
  let id = 42
  fixture.infoRequest = async () => ({ ...info, ACTIVE_USER: id })
  const services = (await fixture.loadStores()).createPluginServices()
  t.after(() => services.settings.dispose())
  await services.settings.load()
  const save = (update) =>
    services.platform.savePreferences(() =>
      services.preferences.setState(update),
    )
  await save((state) => {
    state.autoManageByScope.steam = false
  })
  const original = saved
  assert.equal(JSON.parse(saved).autoManageByAccount["steam.42"].steam, false)
  id = 43
  await assert.rejects(
    save((state) => {
      state.autoManageByScope.steam = true
    }),
    /Library changed/,
  )
  assert.equal(saved, original)
  assert.equal(services.preferences.state.autoManageByScope.steam, false)
})

test("late login adopts an unconfirmed save and keeps edits fenced through recovery", async (t) => {
  await bindAccount(0, null)
  const fence = {}
  window.dloSettingsWritesByAccount = { "steam.42": fence }
  const previous = createSettingsService(fixture.platform, undefined, { fence })
  await previous.load()
  previous.actions.setAppOriginalLaunchOptions("7", "--held")
  const saving = previous.flush().catch(() => {})
  await waitForSave()
  previous.dispose()
  const { settings } = (await fixture.loadStores()).createPluginServices()
  t.after(() => settings.dispose())
  fixture.switchUser(42)
  fixture.infoRequest = async () => ({ ...info, ACTIVE_USER: 42 })
  await settings.load()
  assert.equal(settings.readOnly.state, true)
  await assert.rejects(
    settings.update(() => {}),
    /pending/,
  )
  fixture.release()
  await saving
  await settle()
  assert.equal(settings.readOnly.state, false)
  assert.equal(settings.persisted().profiles[7].originalLaunchOptions, "--held")
  assert.equal(fixture.saves, 1)
})

test("late login inherits a backup insertion and waits before clearing history", async (t) => {
  await bindAccount(0, null)
  const fence = {}
  window.dloSettingsWritesByAccount = { "steam.42": fence }
  const gate = Promise.withResolvers()
  fixture.platform.saveBackup = () => gate.promise
  const previous = createSettingsService(fixture.platform, undefined, { fence })
  const saving = previous.saveBackup("7", "--before")
  previous.dispose()
  const { settings, platform } = (
    await fixture.loadStores()
  ).createPluginServices()
  t.after(() => settings.dispose())
  fixture.switchUser(42)
  fixture.infoRequest = async () => ({ ...info, ACTIVE_USER: 42 })
  await settings.load()
  let clears = 0
  platform.deleteAllBackups = async () => {
    clears++
  }
  platform.listBackups = async () => []
  const clearing = settings.deleteAllBackups("7")
  await settle()
  assert.equal(clears, 0)
  gate.resolve()
  await Promise.all([clearing, saving])
  assert.equal(clears, 1)
})

test("a reused factory binds a new account without reviving the previous login", async () => {
  const first = await bindAccount(42)
  await first.platformAdapter.loadSettings()
  fixture.switchUser(43)
  fixture.infoRequest = async () => ({ ...info, ACTIVE_USER: 43 })
  const next = await fixture.rebind()
  assert.equal(next.platformAdapter.awaitingLogin, true)
  assert.equal(next.storeAdapter.lifecycle.isCurrent(), false)
  await next.platformAdapter.loadSettings()
  assert.deepEqual(fixture.calls.at(-1), ["get_settings", 43])
  assert.equal(next.storeAdapter.lifecycle.isCurrent(), true)
  assert.equal(first.storeAdapter.lifecycle.isCurrent(), false)
  await assert.rejects(first.platformAdapter.loadSettings(), /Library changed/)
  assert.equal((await fixture.rebind()).platformAdapter.account, 43)
})

test("Decky picks real paths, quotes POSIX arguments and handles cancellation", async () => {
  const { platform } = fixture
  fixture.pick = (type, folder) => {
    assert.equal(type, "file")
    assert.equal(folder, info.DECKY_USER_HOME)
    return { realpath: "/games/Deck's Game", path: "link" }
  }
  assert.equal(
    platform.formatExecutablePath(await platform.pickFile()),
    "'/games/Deck'\"'\"'s Game'",
  )
  assert.equal(platform.formatExecutablePath("/games/a&b"), "'/games/a&b'")
  assert.equal(platform.formatExecutablePath("/bin/game"), "/bin/game")
  fixture.pick = () => Promise.reject(new Error("cancelled"))
  assert.equal(await platform.pickFile(), null)
})

test("auto-apply keeps a full-path wrapper and its legacy profile intact", async () => {
  fixture.live = info.FULL_SH_COMMAND_PATH + " /bin/wrapper %command%"
  const original = "--original"
  fixture.settings.profiles[413150] = {
    state: {},
    originalLaunchOptions: original,
  }
  fixture.release()
  await actions.autoApplyIfEligible("413150")
  assert.equal(
    fixture.live,
    info.FULL_SH_COMMAND_PATH + " /bin/wrapper %command%",
  )
  assert.equal(fixture.saves, 0)
  assert.equal(
    fixture.settings.profiles[413150].originalLaunchOptions,
    original,
  )
})

async function waitForSave() {
  for (let n = 0; n < 20 && !fixture.saves; n++)
    await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fixture.saves, 1)
}
async function applyManual() {
  fixture.shortcutRead = fixture.live
  const snapshot = await new Promise((resolve) => {
    const stop = fixture.store.subscribeApp("1", (value) => {
      if (value.status === "loading") return
      stop()
      resolve(value)
    })
  })
  return actions.applyManagedCommand(snapshot)
}

test("empty originals are persisted and cached before DLO replaces Steam's field", async () => {
  const applying = applyManual()
  await waitForSave()
  assert.equal(fixture.live, "")
  assert.deepEqual(fixture.writes, [])
  fixture.release()
  await applying
  assert.equal(fixture.settings.profiles[1].originalLaunchOptions, "")
  assert.equal(
    fixture.client.getQueryData(["settings"]).profiles[1].originalLaunchOptions,
    "",
  )
  assert.equal(fixture.live, info.COMMAND)
  assert(
    fixture.events.indexOf("save completed") <
      fixture.events.indexOf("steam write"),
  )
  await restoreAppLaunchOptions(
    launchOptionsLifecycle,
    1,
    fixture.client.getQueryData(["settings"]).profiles[1],
    info,
  )
  assert.equal(fixture.live, "")
})

test("unloading during a slow save leaves displaced arguments intact", async () => {
  fixture.live = "--original"
  const applying = applyManual()
  await waitForSave()
  launchOptionsLifecycle.active = false
  fixture.release()
  await applying
  assert.equal(fixture.live, "--original")
  assert.deepEqual(fixture.writes, [])
})

test("automatic Apply preserves a prior profile when history fails and can retry", async () => {
  fixture.live = "--before"
  fixture.settings.profiles[1] = {
    state: {},
    originalLaunchOptions: "--stored",
  }
  fixture.release()
  const before = structuredClone(fixture.settings)
  const save = fixture.platform.saveBackup
  fixture.platform.saveBackup = async () => {
    throw Error("Permission denied")
  }
  await assert.rejects(actions.autoApplyIfEligible("1"), /Permission denied/)
  assert.equal(fixture.live, "--before")
  assert.equal(fixture.saves, 0)
  assert.deepEqual(fixture.writes, [])
  assert.deepEqual(fixture.settings, before)
  fixture.platform.saveBackup = save
  await actions.autoApplyIfEligible("1")
  assert.equal(fixture.settings.profiles[1].originalLaunchOptions, "--before")
  assert.equal(fixture.live, info.COMMAND)
})

test("a failed save cannot install DLO or publish an unsaved original", async () => {
  fixture.live = "--original"
  fixture.error = Error("disk full")
  const applying = applyManual()
  await waitForSave()
  fixture.release()
  await assert.rejects(applying, /disk full/)
  assert.equal(fixture.live, "--original")
  assert.deepEqual(fixture.writes, [])
  assert.equal(fixture.client.getQueryData(["settings"]).profiles[1], undefined)
})

test("manual Apply with auto-management off preserves existing profile and global settings", async () => {
  fixture.live = "--original"
  fixture.nonSteam = true
  fixture.prefs.autoManageByScope["steam-non-steam"] = false
  fixture.settings = {
    profiles: {
      1: {
        state: { local: true },
        originalLaunchOptions: "",
        disableAutoManageLaunchOptions: true,
        overrideCommand: "game",
      },
      2: { state: {}, originalLaunchOptions: "--other" },
    },
    launchOptions: [{ id: "local", name: "Option", on: "--flag" }],
    environmentVariableMerges: [],
  }
  const before = structuredClone(fixture.settings)
  const applying = applyManual()
  await waitForSave()
  fixture.release()
  await applying
  assert.deepEqual(fixture.settings.profiles[1], {
    ...before.profiles[1],
    originalLaunchOptions: "--original",
  })
  assert.deepEqual(fixture.settings.profiles[2], before.profiles[2])
  assert.equal(fixture.settings.launchOptions[0].on, "--flag")
  await restoreAppLaunchOptions(
    launchOptionsLifecycle,
    1,
    fixture.client.getQueryData(["settings"]).profiles[1],
    info,
  )
  assert.equal(fixture.live, "--original")
})

test("a failed shortcut read neither saves a profile nor changes Steam", async () => {
  fixture.nonSteam = true
  fixture.shortcutRead = null
  fixture.live = "--moondeck"
  await actions.autoApplyIfEligible("1")
  assert.equal(fixture.saves, 0)
  assert.deepEqual(fixture.writes, [])
  assert.equal(fixture.live, "--moondeck")
})

test("VDF-only shortcuts skip saves and writes until Steam provides live arguments", async () => {
  fixture.nonSteam = true
  fixture.live = undefined
  fixture.shortcutRead = "--file"
  fixture.settings.profiles[1] = { originalLaunchOptions: "--saved", state: {} }
  fixture.release()

  const snapshot = await new Promise((resolve) => {
    const stop = fixture.store.subscribeApp("1", (value) => {
      if (value.status === "loading") return
      stop()
      resolve(value)
    })
  })
  assert.equal(snapshot.currentCommand, "--file")
  assert.equal(snapshot.isAuthoritative, false)
  await assert.rejects(actions.applyManagedCommand(snapshot), /Cannot apply/)
  await actions.autoApplyIfEligible("1")
  assert.equal(fixture.saves, 0)
  assert.deepEqual(fixture.writes, [])
  assert.equal(fixture.settings.profiles[1].originalLaunchOptions, "--saved")

  fixture.live = "--newer"
  await actions.autoApplyIfEligible("1")
  assert.equal(fixture.settings.profiles[1].originalLaunchOptions, "--newer")
  assert.deepEqual(fixture.writes, [info.COMMAND])
})

test("a missing launcher leaves unwrapped arguments intact", async () => {
  fixture.live = "--original"
  fixture.hasScript = false
  const applying = actions.autoApplyIfEligible("1")
  await waitForSave()
  fixture.release()
  await applying
  assert.equal(fixture.live, "--original")
})

test("options another tool wrapped behind DLO's command are not saved as the original", async () => {
  const wrapped = "~/.dlo/run /usr/libexec/armada/armada-game-launch %command%"
  fixture.live = wrapped
  fixture.settings.profiles[1] = {
    state: {},
    originalLaunchOptions: "/usr/libexec/armada/armada-game-launch %command%",
  }
  fixture.release()
  await applyManual()
  assert.equal(fixture.saves, 0)
  assert.equal(
    fixture.settings.profiles[1].originalLaunchOptions,
    "/usr/libexec/armada/armada-game-launch %command%",
  )
  assert.equal(fixture.live, wrapped)
})

const getAllEvent = "dlo-get-launch-options"
const setEvent = "dlo-set-app-launch-options"
const getEvent = "dlo-get-app-launch-options"
const request = (type, detail = {}) =>
  new Promise((resolve) =>
    window.dispatchEvent(
      new CustomEvent(type, { detail: { ...detail, onResult: resolve } }),
    ),
  )
const ids = (result) => result.launchOptions.map((item) => item.id)

function withApiOptions() {
  fixture.release()
  fixture.settings = {
    profiles: {},
    launchOptions: [
      { id: "fsr", name: "FSR", on: "PROTON_FSR4_UPGRADE=1" },
      { id: "hud", name: "HUD", on: "mangohud", enableGlobally: true },
      // The first option of a value group is its fallback (on by default).
      { id: "low", name: "Preset", valueId: "preset", valueName: "Low" },
      { id: "high", name: "Preset", valueId: "preset", valueName: "High" },
    ],
    environmentVariableMerges: [],
  }
  return dloApi.registerAppLaunchOptionsApi(fixture.services)
}

test("get-launch-options returns all configured launch options without writing", async () => {
  withApiOptions()
  const result = await request(getAllEvent)
  assert.equal(result.ok, true)
  assert.deepEqual(ids(result), ["fsr", "hud", "low", "high"])
  assert.deepEqual(result.launchOptions[0], {
    id: "fsr",
    name: "FSR",
    on: "PROTON_FSR4_UPGRADE=1",
    off: "",
    enableGlobally: false,
    group: "",
    valueId: "",
    valueName: "",
    fallbackValue: false,
    priority: 0,
  })
  assert.equal(result.launchOptions[1].enableGlobally, true)
  assert.equal(result.launchOptions[2].valueId, "preset")
  assert.equal(result.launchOptions[2].valueName, "Low")
  assert.equal(fixture.saves, 0)
  assert.deepEqual(fixture.writes, [])
})

test("set enables an accepted option and puts DLO in front of the game", async () => {
  withApiOptions()
  fixture.live = "-novid"
  assert.equal(window.deckyLaunchOptionsApiVersion, 1)
  const result = await request(setEvent, { appid: "620", state: { fsr: true } })
  assert.equal(result.ok, true)
  assert.equal(result.appid, 620)
  assert.equal(result.managed, true)
  assert.deepEqual(ids(result), ["fsr", "hud", "low"])
  assert.deepEqual(
    result.launchOptions.find((item) => item.id === "fsr"),
    {
      id: "fsr",
      name: "FSR",
      on: "PROTON_FSR4_UPGRADE=1",
      off: "",
      enableGlobally: false,
      group: "",
      valueId: "",
      valueName: "",
      fallbackValue: false,
      priority: 0,
    },
  )
  assert.equal(fixture.settings.profiles[620].state.fsr, true)
  assert.equal(fixture.settings.profiles[620].originalLaunchOptions, "-novid")
  assert.equal(fixture.live, info.COMMAND)
  assert(
    fixture.events.lastIndexOf("save completed") <
      fixture.events.indexOf("steam write"),
  )
})

test("set uses the app page rules for global options and value groups", async () => {
  withApiOptions()
  fixture.live = info.COMMAND
  let result = await request(setEvent, {
    appid: 620,
    state: { hud: false, high: true },
  })
  assert.deepEqual(ids(result), ["high"])
  result = await request(setEvent, {
    appid: 620,
    state: { hud: true, low: true },
  })
  assert.deepEqual(ids(result), ["hud", "low"])
  // A global option switched back on leaves no per-app override behind.
  assert.deepEqual(fixture.settings.profiles[620].state, { low: true })
  // Turning off a value group option disables the whole group for the app.
  result = await request(setEvent, {
    appid: 620,
    state: { low: false },
  })
  assert.deepEqual(ids(result), ["hud"])
  // Like a visit to the app page, an already wrapped game keeps its command.
  assert(fixture.writes.every((value) => value === info.COMMAND))
  assert.equal(fixture.live, info.COMMAND)
})

test("set refuses unknown ids and bad input without touching anything", async () => {
  withApiOptions()
  fixture.live = "-novid"
  const before = structuredClone(fixture.settings)
  const refusals = [
    [{ appid: 620, state: { fsr: true, injected: true } }, /injected/],
    [{ appid: 620, state: { fsr: "yes" } }, /true or false/],
    [{ appid: 620 }, /true or false/],
    [{ appid: -1, state: {} }, /positive integer/],
    [{ appid: "abc", state: {} }, /positive integer/],
    [{ appid: "0x26c", state: {} }, /positive integer/],
    [{ appid: true, state: {} }, /positive integer/],
  ]
  for (const [detail, error] of refusals) {
    const result = await request(setEvent, detail)
    assert.equal(result.ok, false)
    assert.match(result.error, error)
  }
  assert.deepEqual(fixture.settings, before)
  assert.equal(fixture.saves, 0)
  assert.deepEqual(fixture.writes, [])
  assert.equal(fixture.live, "-novid")
})

test("set keeps the app untouched when its auto-management is off", async () => {
  withApiOptions()
  fixture.live = "-novid"
  fixture.settings.profiles[620] = {
    state: {},
    originalLaunchOptions: "",
    disableAutoManageLaunchOptions: true,
  }
  const result = await request(setEvent, { appid: 620, state: { fsr: true } })
  assert.equal(result.ok, true)
  assert.equal(result.managed, false)
  assert.equal(fixture.settings.profiles[620].state.fsr, true)
  assert.deepEqual(fixture.writes, [])
})

test("set refuses an app Steam does not know before saving anything", async () => {
  withApiOptions()
  fixture.unknownApps.add(123456789)
  const result = await request(setEvent, {
    appid: 123456789,
    state: { fsr: true },
  })
  assert.match(result.error, /unknown app 123456789/)
  assert.equal(fixture.saves, 0)
  assert.deepEqual(fixture.writes, [])
})

test("set leaves Steam alone when auto-management is off for Steam apps", async () => {
  withApiOptions()
  fixture.live = "-novid"
  fixture.prefs.autoManageByScope.steam = false
  const result = await request(setEvent, { appid: 620, state: { fsr: true } })
  assert.equal(result.ok, true)
  assert.equal(result.managed, false)
  assert.equal(fixture.settings.profiles[620].state.fsr, true)
  assert.deepEqual(fixture.writes, [])
  assert.equal(fixture.live, "-novid")
})

test("the public API reports checked selections even when a different option supplies an Off command", async () => {
  withApiOptions()
  fixture.settings.launchOptions.push({ id: "unchecked", off: "--off" })
  const result = await request(getEvent, { appid: 620 })
  assert.deepEqual(ids(result), ["hud", "low"])
  const { settings: settingsService } = fixture.services
  assert.deepEqual(
    settingsService.actions
      .getAppActiveLaunchOptions("620")
      .map((item) => item.id),
    ["hud", "unchecked"],
  )
})

test("get reports active options and wrapping without writing", async () => {
  withApiOptions()
  fixture.live = `FOO=1 ${info.COMMAND}`
  fixture.settings.profiles[620] = {
    state: { fsr: true },
    originalLaunchOptions: "",
  }
  const result = await request(getEvent, { appid: 620 })
  assert.equal(result.managed, true)
  assert.deepEqual(ids(result), ["fsr", "hud", "low"])
  fixture.live = "-novid"
  assert.equal((await request(getEvent, { appid: 620 })).managed, false)
  assert.equal(fixture.saves, 0)
  assert.deepEqual(fixture.writes, [])
})

test("concurrent sets are applied one after another", async () => {
  withApiOptions()
  fixture.live = info.COMMAND
  const results = await Promise.all([
    request(setEvent, { appid: 620, state: { fsr: true } }),
    request(setEvent, { appid: 620, state: { hud: false } }),
    request(setEvent, { appid: 400, state: { fsr: true } }),
  ])
  assert(results.every((result) => result.ok))
  assert.deepEqual(fixture.settings.profiles[620].state, {
    fsr: true,
    hud: false,
  })
  assert.deepEqual(fixture.settings.profiles[400].state, { fsr: true })
})

test("unloading stops the API and refuses late requests", async () => {
  const unregister = withApiOptions()
  launchOptionsLifecycle.active = false
  assert.match((await request(getEvent, { appid: 620 })).error, /unloading/)
  assert.match((await request(getAllEvent)).error, /unloading/)
  unregister()
  assert.equal(window.deckyLaunchOptionsApiVersion, undefined)
  let answered = false
  window.dispatchEvent(
    new CustomEvent(getEvent, {
      detail: { appid: 620, onResult: () => (answered = true) },
    }),
  )
  window.dispatchEvent(
    new CustomEvent(getAllEvent, {
      detail: { onResult: () => (answered = true) },
    }),
  )
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(answered, false)
})

test("applyLaunchOptions handles synchronous cached Steam details and unregisters", async () => {
  withApiOptions()
  fixture.live = "-novid"
  let unregistrations = 0
  let notify
  SteamClient.Apps.RegisterForAppDetails = (appid, callback) => {
    notify = callback
    callback({ strLaunchOptions: appid === 620 ? fixture.live : "-novid" })
    return {
      unregister() {
        unregistrations++
      },
    }
  }
  const write = SteamClient.Apps.SetAppLaunchOptions
  SteamClient.Apps.SetAppLaunchOptions = (id, command) => {
    write(id, command)
    notify({ strLaunchOptions: command })
  }
  const onResult = await request(setEvent, { appid: 620, state: { fsr: true } })
  assert.equal(onResult.ok, true)
  assert.equal(onResult.managed, true)
  assert.equal(fixture.live, info.COMMAND)
  await Promise.resolve()
  // Preflight, snapshot, conditional setter and post-write observation.
  assert.equal(unregistrations, 4)

  fixture.prefs.autoManageByScope.steam = false
  const offResult = await request(setEvent, {
    appid: 400,
    state: { fsr: true },
  })
  assert.equal(offResult.ok, true)
  assert.equal(offResult.managed, false)
  await Promise.resolve()
  assert.equal(unregistrations, 6)
})

test("a stalled Steam details callback in applyLaunchOptions times out without wedging the queue", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  withApiOptions()
  fixture.live = info.COMMAND
  let calls = 0
  let unsubscribed = false
  let secondSubscribeReady
  const secondSubscribed = new Promise((resolve) => {
    secondSubscribeReady = resolve
  })
  const originalRegister = SteamClient.Apps.RegisterForAppDetails
  SteamClient.Apps.RegisterForAppDetails = (appid, callback) => {
    calls++
    if (calls !== 2) return originalRegister(appid, callback)
    fixture.live = "--external"
    secondSubscribeReady()
    return {
      unregister() {
        unsubscribed = true
      },
    }
  }
  const setPromise = request(setEvent, { appid: 620, state: { fsr: true } })
  const getAllPromise = request(getAllEvent)
  await secondSubscribed
  t.mock.timers.tick(5000)
  const [setResult, getAllResult] = await Promise.all([
    setPromise,
    getAllPromise,
  ])
  assert.equal(setResult.ok, false)
  assert.equal(setResult.settingsSaved, true)
  assert.equal(setResult.managed, null)
  assert.ok(ids(setResult).includes("fsr"))
  assert.equal((await request(getEvent, { appid: 620 })).managed, false)
  assert.equal(unsubscribed, true)
  assert.equal(getAllResult.ok, true)
  assert.deepEqual(ids(getAllResult), ["fsr", "hud", "low", "high"])
})

test("Set cannot reuse a pre-save command when the shortcut is unreadable", async () => {
  withApiOptions()
  fixture.nonSteam = true
  fixture.prefs.autoManageByScope["steam-non-steam"] = false
  fixture.live = info.COMMAND
  const save = fixture.platform.saveSettings
  fixture.platform.saveSettings = async (data) => {
    await save(data)
    fixture.live = "--external"
    fixture.shortcutRead = null
  }
  const result = await request(setEvent, { appid: 620, state: { fsr: true } })
  assert.equal(result.ok, false)
  assert.equal(result.settingsSaved, true)
  assert.equal(result.managed, null)
  assert.ok(ids(result).includes("fsr"))
  assert.equal((await request(getEvent, { appid: 620 })).managed, false)
  assert.deepEqual(fixture.writes, [])
})

test("Set rechecks Steam if the launcher is missing and a save overlaps an edit", async () => {
  withApiOptions()
  fixture.settings.profiles[620] = {
    state: {},
    originalLaunchOptions: "--saved",
  }
  fixture.hasScript = false
  fixture.live = "--before"
  const save = fixture.platform.saveSettings
  fixture.platform.saveSettings = async (data) => {
    await save(data)
    if (data.profiles[620].originalLaunchOptions === "--before")
      fixture.live = info.COMMAND
  }
  const result = await request(setEvent, { appid: 620, state: { fsr: true } })
  assert.equal(result.ok, true)
  assert.equal(result.managed, true)
  assert.equal((await request(getEvent, { appid: 620 })).managed, true)
  assert.deepEqual(fixture.writes, [])
  assert.equal(fixture.settings.profiles[620].originalLaunchOptions, "--saved")
})

test("Get reads the live command after delayed launcher metadata", async () => {
  withApiOptions()
  fixture.live = info.COMMAND
  const started = Promise.withResolvers()
  const gate = Promise.withResolvers()
  fixture.infoRequest = () => {
    started.resolve()
    return gate.promise
  }
  const getting = request(getEvent, { appid: 620 })
  await started.promise
  fixture.live = "--edited"
  gate.resolve(info)
  const result = await getting
  assert.equal(result.ok, true)
  assert.equal(result.managed, false)
  assert.deepEqual(fixture.writes, [])
})

test("Set preserves an original edited while launcher readiness is pending", async () => {
  withApiOptions()
  fixture.live = "--before"
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  fixture.store.isLauncherReady = () => {
    started.resolve()
    return gate.promise
  }
  const setting = request(setEvent, { appid: 620, state: { fsr: true } })
  await started.promise
  const { settings: settingsService } = fixture.services
  settingsService.actions.setAppOriginalLaunchOptions("620", "--typed")
  await settingsService.flush()
  gate.resolve(true)
  const result = await setting
  assert.equal(result.ok, true)
  assert.equal(result.managed, false)
  assert.equal(fixture.settings.profiles[620].originalLaunchOptions, "--typed")
  assert.deepEqual(fixture.writes, [])
})

test("mounted command and automatic apply observers recover together after metadata fails", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  fixture.infoError = new Error("backend starting")
  fixture.release()
  const commands = []
  const applications = []
  t.after(fixture.platform.observeInfo(({ COMMAND }) => commands.push(COMMAND)))
  t.after(
    fixture.platform.observeInfo(() =>
      applications.push(actions.autoApplyIfEligible("620")),
    ),
  )
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(commands, [])
  assert.equal(applications.length, 0)
  fixture.infoError = null
  t.mock.timers.tick(1000)
  await new Promise((resolve) => setImmediate(resolve))
  await Promise.all(applications)
  assert.deepEqual(commands, [info.COMMAND])
  assert.equal(applications.length, 1)
  assert.deepEqual(fixture.writes, [info.COMMAND])
  const cached = []
  t.after(fixture.platform.observeInfo((value) => cached.push(value)))
  assert.deepEqual(cached, [info])
})

test("metadata observers stop retrying on unmount and still accept an external recovery", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  fixture.infoError = new Error("backend starting")
  const stop = fixture.platform.observeInfo(() => assert.fail("stale observer"))
  await new Promise((resolve) => setImmediate(resolve))
  stop()
  fixture.infoError = null
  t.mock.timers.tick(1000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fixture.platform.cachedInfo, undefined)

  fixture.infoError = new Error("backend still starting")
  const commands = []
  t.after(fixture.platform.observeInfo(({ COMMAND }) => commands.push(COMMAND)))
  await new Promise((resolve) => setImmediate(resolve))
  fixture.infoError = null
  await fixture.platform.getInfo()
  t.mock.timers.tick(1000)
  assert.deepEqual(commands, [info.COMMAND])
})

test("a successful info retry reclassifies an open page without a new Steam event", async () => {
  fixture.live = info.COMMAND
  fixture.infoError = new Error("backend starting")
  const snapshots = []
  const stop = fixture.store.subscribeApp("1", (s) => snapshots.push(s))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(snapshots.at(-1).status, "unknown")
  assert.equal(snapshots.at(-1).isExactManagedCommand, false)
  assert.equal(fixture.platform.cachedInfo, undefined)
  fixture.infoError = null
  await fixture.platform.getInfo()
  assert.deepEqual(fixture.platform.cachedInfo, info)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(snapshots.at(-1).status, "managed")
  assert.equal(snapshots.at(-1).isExactManagedCommand, true)
  stop()
})

test("an isolated Steam subscription retries metadata and enables Browse without an external read", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  fixture.live = info.COMMAND
  fixture.infoError = Error("backend starting")
  const snapshots = []
  t.after(fixture.store.subscribeApp("1", (s) => snapshots.push(s)))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fixture.platform.canPickFile, false)
  assert.equal(snapshots.at(-1).status, "unknown")
  fixture.infoError = null
  t.mock.timers.tick(1000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fixture.platform.canPickFile, true)
  assert.equal(snapshots.at(-1).status, "managed")
  assert.equal(snapshots.at(-1).isExactManagedCommand, true)
})

test("a hung metadata request times out for Browse and cannot overwrite a successful retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const pending = Promise.withResolvers()
  let reads = 0
  fixture.infoRequest = () => (++reads === 1 ? pending.promise : info)
  const snapshots = []
  t.after(fixture.store.subscribeApp("1", (s) => snapshots.push(s)))
  const browse = assert.rejects(
    fixture.platform.pickFile(),
    /metadata timed out/,
  )
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fixture.platform.canPickFile, false)
  assert.equal(reads, 1)
  t.mock.timers.tick(5000)
  await browse
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(snapshots.at(-1).status, "unknown")
  assert.equal(snapshots.at(-1).isAuthoritative, true)
  t.mock.timers.tick(1000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(reads, 2)
  assert.equal(fixture.platform.canPickFile, true)
  assert.equal(snapshots.at(-1).status, "unmanaged")
  pending.resolve({ ...info, DECKY_USER_HOME: "/stale" })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fixture.platform.cachedInfo, info)
  assert.equal(snapshots.length, 2)
})

test("a closed app page cancels its own metadata retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  fixture.infoError = Error("backend starting")
  const stop = fixture.store.subscribeApp("1", () => {})
  await new Promise((resolve) => setImmediate(resolve))
  stop()
  fixture.infoError = null
  t.mock.timers.tick(1000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fixture.platform.cachedInfo, undefined)
})

test("shortcut completion supersedes a loading snapshot waiting for metadata recovery", async (t) => {
  fixture.nonSteam = true
  fixture.live = info.COMMAND
  fixture.infoError = new Error("backend starting")
  let complete
  fixture.shortcutRead = new Promise((resolve) => {
    complete = resolve
  })
  const snapshots = []
  t.after(fixture.store.subscribeApp("1", (s) => snapshots.push(s)))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(snapshots.at(-1).status, "loading")
  fixture.infoError = null
  complete(info.COMMAND)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(
    snapshots.map((s) => s.status),
    ["loading", "managed"],
  )
  assert.equal(snapshots.at(-1).isAuthoritative, true)
  assert.equal(snapshots.at(-1).isExactManagedCommand, true)
})

test("auto-apply ignores a local notification during an outstanding shortcut read", async () => {
  fixture.nonSteam = true
  fixture.live = "--before"
  let complete
  fixture.shortcutRead = new Promise((resolve) => {
    complete = resolve
  })
  fixture.release()
  const applying = actions.autoApplyIfEligible("1")
  await new Promise((resolve) => setImmediate(resolve))
  window.dispatchEvent(
    new CustomEvent("dlo-app-launch-options-updated", {
      detail: { appid: 1, launchOptions: "--pending" },
    }),
  )
  complete("--before")
  assert.equal(await applying, undefined)
  assert.equal(fixture.saves, 0)
  assert.deepEqual(fixture.writes, [])
})

test("an edit while a shortcut original is being saved survives automatic apply", async () => {
  fixture.nonSteam = true
  fixture.live = fixture.shortcutRead = "--before"
  const applying = actions.autoApplyIfEligible("1")
  await waitForSave()
  fixture.live = "--newer"
  fixture.release()
  assert.equal(await applying, "unconfirmed")
  assert.equal(fixture.live, "--newer")
  assert.equal(fixture.settings.profiles[1], undefined)
  assert.deepEqual(fixture.writes, [])
})

// Hold the final comparison after the Set API read and auto-apply snapshot.
function delayComparison() {
  const register = SteamClient.Apps.RegisterForAppDetails
  let calls = 0
  return new Promise((resolve) => {
    SteamClient.Apps.RegisterForAppDetails = (id, callback) => {
      if (++calls !== 3) return register(id, callback)
      resolve(() => callback({ strLaunchOptions: fixture.live }))
      return { unregister() {} }
    }
  })
}

test("disabling auto-management while Steam is delivering the final comparison prevents a write", async () => {
  withApiOptions()
  fixture.live = "--before"
  const compared = delayComparison()
  const setting = request(setEvent, { appid: 620, state: { fsr: true } })
  const deliver = await compared
  fixture.prefs.autoManageByScope.steam = false
  deliver()
  const result = await setting
  assert.deepEqual(fixture.writes, [])
  assert.equal(result.managed, false)
})

test("a per-app opt-out also wins during the final comparison", async () => {
  withApiOptions()
  const compared = delayComparison()
  const setting = request(setEvent, { appid: 620, state: { fsr: true } })
  const deliver = await compared
  const settings = structuredClone(fixture.client.getQueryData(["settings"]))
  settings.profiles[620].disableAutoManageLaunchOptions = true
  fixture.settings = structuredClone(settings)
  fixture.client.setQueryData(["settings"], settings)
  deliver()
  assert.equal((await setting).managed, false)
  assert.deepEqual(fixture.writes, [])
})

for (const shortcut of [true, false]) {
  test(`Set refuses an equal command reclassified as ${shortcut ? "a shortcut" : "a Steam app"} at the setter`, async () => {
    withApiOptions()
    fixture.live = fixture.shortcutRead = "--before"
    fixture.nonSteam = !shortcut
    fixture.prefs.autoManageByScope[shortcut ? "steam-non-steam" : "steam"] =
      false
    const register = SteamClient.Apps.RegisterForAppDetails
    let reads = 0
    SteamClient.Apps.RegisterForAppDetails = (id, callback) => {
      if (++reads === 3) fixture.nonSteam = shortcut
      return register(id, callback)
    }
    const result = await request(setEvent, { appid: 620, state: { fsr: true } })
    assert.equal(result.ok, true)
    assert.equal(result.managed, false)
    assert.equal(fixture.settings.profiles[620].originalLaunchOptions, "")
    assert.deepEqual(fixture.writes, [])
  })
}

test("Set reports the unmanaged edit that prevented a conditional write", async () => {
  withApiOptions()
  fixture.live = info.COMMAND
  const compared = delayComparison()
  const setting = request(setEvent, { appid: 620, state: { fsr: true } })
  const deliver = await compared
  fixture.live = "--external"
  deliver()
  const result = await setting
  assert.equal(result.ok, true)
  assert.equal(result.managed, false)
  assert.equal(fixture.live, "--external")
  assert.deepEqual(fixture.writes, [])
})

test("Set fails if Steam cannot verify the command after a refused write", async () => {
  withApiOptions()
  fixture.live = info.COMMAND
  const compared = delayComparison()
  const setting = request(setEvent, { appid: 620, state: { fsr: true } })
  const deliver = await compared
  fixture.live = "--external"
  fixture.unknownApps.add(620)
  deliver()
  const result = await setting
  assert.equal(result.ok, false)
  assert.match(result.error, /could not verify launch options/)
  assert.equal(result.settingsSaved, true)
  assert.equal(result.managed, null)
  assert.equal(result.appid, 620)
  assert.ok(ids(result).includes("fsr"))
  assert.equal(fixture.settings.profiles[620].state.fsr, true)
  assert.deepEqual(fixture.writes, [])
})

test("Set reports the live edit seen by the page before a stale setter acknowledgement", async (t) => {
  withApiOptions()
  fixture.live = "--before"
  const register = SteamClient.Apps.RegisterForAppDetails
  let page, setter
  SteamClient.Apps.RegisterForAppDetails = (id, callback) => {
    page ??= callback
    setter = callback
    return register(id, callback)
  }
  const snapshots = []
  t.after(
    fixture.store.subscribeApp("620", (snapshot) => snapshots.push(snapshot)),
  )
  await settle()
  SteamClient.Apps.SetAppLaunchOptions = (_, value) => {
    const acknowledge = setter
    fixture.live = value
    queueMicrotask(() => {
      fixture.live = "--external"
      page({ strLaunchOptions: fixture.live })
      acknowledge({ strLaunchOptions: value })
    })
  }
  const result = await request(setEvent, { appid: 620, state: { fsr: true } })
  assert.equal(result.ok, true)
  assert.equal(result.managed, false)
  assert.equal(snapshots.at(-1).currentCommand, "--external")
  assert.deepEqual(result, await request(getEvent, { appid: 620 }))
})

async function openManagedPage(t) {
  fixture.release()
  fixture.prefs.autoManageByScope = { steam: false, "steam-non-steam": false }
  fixture.settings.profiles[620] = {
    state: {},
    originalLaunchOptions: "--important",
  }
  fixture.live = info.COMMAND
  await fixture.services.settings.load()
  const snapshots = []
  t.after(
    fixture.store.subscribeApp("620", (snapshot) => snapshots.push(snapshot)),
  )
  await settle()
  return snapshots
}

test("Revert keeps Original when the page sees a new wrapper before a stale setter acknowledgement", async (t) => {
  const register = SteamClient.Apps.RegisterForAppDetails
  let page, setter
  SteamClient.Apps.RegisterForAppDetails = (id, callback) => {
    page ??= callback
    setter = callback
    return register(id, callback)
  }
  const snapshots = await openManagedPage(t)
  const wrapper = `mangohud ${info.COMMAND}`
  SteamClient.Apps.SetAppLaunchOptions = (_, value) => {
    const acknowledge = setter
    fixture.live = value
    queueMicrotask(() => {
      fixture.live = wrapper
      page({ strLaunchOptions: fixture.live })
      acknowledge({ strLaunchOptions: value })
    })
  }
  await assert.rejects(actions.revertToOriginal(snapshots.at(-1)), /verified/)
  assert.equal(snapshots.at(-1).currentCommand, wrapper)
  assert.equal(fixture.live, wrapper)
  assert.equal(
    fixture.settings.profiles[620].originalLaunchOptions,
    "--important",
  )
  assert.equal(fixture.saves, 0)
})

for (const result of [
  "scope changed",
  "unavailable",
  "unverified shortcut",
  "confirmed",
]) {
  test(`Revert checks the field after acknowledgement (${result})`, async (t) => {
    fixture.nonSteam = result === "unverified shortcut"
    const snapshots = await openManagedPage(t)
    const write = SteamClient.Apps.SetAppLaunchOptions
    SteamClient.Apps.SetAppLaunchOptions = (id, command) => {
      write(id, command)
      queueMicrotask(() => {
        if (result === "scope changed") fixture.nonSteam = true
        if (result === "unavailable") fixture.unknownApps.add(id)
        // The fallback still displays the target text without verifying it.
        if (result === "unverified shortcut") fixture.shortcutRead = null
      })
    }
    const reverted = actions.revertToOriginal(snapshots.at(-1))
    if (result === "confirmed") assert.equal(await reverted, "--important")
    else await assert.rejects(reverted, /verified/)
    assert.deepEqual(fixture.writes, ["--important"])
    assert.equal(
      fixture.settings.profiles[620].originalLaunchOptions,
      result === "confirmed" ? "" : "--important",
    )
    assert.equal(fixture.saves, result === "confirmed" ? 1 : 0)
  })
}

test("Set reports partial success when post-write verification is unavailable", async () => {
  withApiOptions()
  fixture.live = "--before"
  const write = SteamClient.Apps.SetAppLaunchOptions
  SteamClient.Apps.SetAppLaunchOptions = (id, command) => {
    write(id, command)
    fixture.unknownApps.add(id)
  }
  const result = await request(setEvent, { appid: 620, state: { fsr: true } })
  assert.equal(result.ok, false)
  assert.equal(result.settingsSaved, true)
  assert.equal(result.managed, null)
  assert.ok(ids(result).includes("fsr"))
  assert.equal(fixture.live, info.COMMAND)
})

test("Set checks the live command when Steam misses its write acknowledgement", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  withApiOptions()
  fixture.live = "--before"
  let wrote
  const written = new Promise((resolve) => {
    wrote = resolve
  })
  SteamClient.Apps.SetAppLaunchOptions = (_id, command) => {
    fixture.live = command
    wrote()
  }
  const setting = request(setEvent, { appid: 620, state: { fsr: true } })
  await written
  t.mock.timers.tick(5000)
  const result = await setting
  assert.equal(result.ok, true)
  assert.equal(result.managed, true)
  assert.equal(fixture.settings.profiles[620].originalLaunchOptions, "--before")
})

test("auto-apply preserves DLO invocations in inline shell wrappers and the prior original", async () => {
  withApiOptions()
  fixture.settings.profiles[620] = {
    state: {},
    originalLaunchOptions: "--original",
  }
  for (const wrapper of [
    `bash -c 'echo "#"; exec "$@"' -- ~/.dlo/run %command%`,
    `bash -c 'echo ready # preparation\nexec "$@"' -- ~/.dlo/run %command%`,
    `bash -c 'echo status#1 && exec "$@"' -- ~/.dlo/run %command%`,
    `bash -c 'exec "$@" -- ~/.dlo/run %command%' -- gamescope -f`,
    `bash -c 'exec "$@" ~/.dlo/run %command%' -- mangohud`,
    `bash -c 'exec "$@" ~/.dlo/run %command%' -- env`,
    `bash -c 'exec "$@" /home/deck/.dlo/run %command%' -- mangohud`,
    `/usr/bin/time -f "%e seconds" -o output nice --adjustment=3 ~/.dlo/run %command%`,
    `bash -c 'exec "$@"' -- ~/.dlo/run %command%`,
    `bash -c 'exec "$@"' -- bash -c 'exec ~/.dlo/run "$@"' -- %command%`,
    `bash -c 'printf "ready"; exec "\${@}"' label sh -c 'exec "$@"' -- mangohud ~/.dlo/run %command%`,
    `bash -c 'exec ~/.dlo/run "$@"' -- %command%`,
    `bash -e -c 'exec ~/.dlo/run "$@"' -- %command%`,
    `bash --noprofile -c 'exec ~/.dlo/run "$@"' -- %command%`,
    `bash --norc -e -o pipefail -c 'exec ~/.dlo/run "$@"' -- %command%`,
    `env -S 'WINEDLLOVERRIDES=foo=n,b;bar=n,b' bash -c 'exec ~/.dlo/run "$@"' -- %command%`,
    `env --split-string="WINEDLLOVERRIDES=foo=n,b;bar=n,b" ~/.dlo/run %command%`,
    `bash -c 'exec ~/.dlo/run "\${@}"' -- %command%`,
    `bash -c 'exec mangohud ~/.dlo/run "$@"' -- %command%`,
    `bash -c 'exec /usr/bin/gamemoderun mangohud --dlsym /home/deck/.dlo/run "\${*}"' -- %command%`,
    `sh -c 'exec gamescope -f -- env FOO=1 ~/.dlo/run "\${1}"' -- %command%`,
    `bash -c 'env -S ~/.dlo/run "$@"' -- %command%`,
    `bash -c 'env --split-string="/home/deck/.dlo/run --flag" "$@"' -- %command%`,
    `bash -c 'env -S "-u LD_PRELOAD ~/.dlo/run" "$@"' -- %command%`,
    `bash -c 'env -u LD_PRELOAD ~/.dlo/run "$@"' -- %command%`,
    `bash -c 'exec /usr/bin/env -i --unset LD_PRELOAD -C /tmp -- ~/.dlo/run "$@"' -- %command%`,
    `/bin/sh -c 'prepare && exec "/home/deck/.dlo/run" "$@"' -- %command%`,
    `bash -lc 'echo ready; ~/.dlo/run /bin/wrapper "$@"' -- %command%`,
    `sh -c 'echo "$1"; shift; exec ~/.dlo/run "$@"' -- ready %command%`,
    `bash -c 'exec ~/.dlo/run %command%'`,
    `prepare && ~/.dlo/run /bin/wrapper %command%`,
    `env LABEL="a && b" ~/.dlo/run %command%`,
  ]) {
    fixture.live = wrapper
    assert.equal(
      (await request(getEvent, { appid: 620 })).managed,
      true,
      wrapper,
    )
    await actions.autoApplyIfEligible("620")
    assert.equal(fixture.live, wrapper)
    assert.equal(
      fixture.settings.profiles[620].originalLaunchOptions,
      "--original",
    )
  }
  assert.equal(fixture.saves, 0)
  assert.deepEqual(fixture.writes, [])
})

test("Set never backs up a forwarding script with an appended launcher as the original", async () => {
  withApiOptions()
  fixture.settings.profiles[620] = {
    state: {},
    originalLaunchOptions: "--saved",
  }
  const backups = []
  fixture.platform.saveBackup = async (_, command) => backups.push(command)
  for (const wrapper of [
    `bash -c 'exec "$@" -- ~/.dlo/run %command%' -- gamescope -f`,
    `bash -c 'exec "\${@}" ~/.dlo/run %command%' -- mangohud`,
    `bash -c 'exec "$@" ~/.dlo/run "$0"' %command%`,
    `bash -c 'exec "$@" ~/.dlo/run %command%' -- custom-wrapper`,
  ]) {
    fixture.live = wrapper
    const result = await request(setEvent, { appid: 620, state: { fsr: true } })
    assert.equal(result.ok, true)
    assert.equal(fixture.live, wrapper)
    assert.equal(
      fixture.settings.profiles[620].originalLaunchOptions,
      "--saved",
    )
  }
  assert.deepEqual(backups, [])
  assert.deepEqual(fixture.writes, [])
})

test("commented forwarding and time option data cannot authorize a dismount write", async () => {
  withApiOptions()
  fixture.prefs.autoManageByScope.steam = false
  const profile = { state: {}, originalLaunchOptions: "--saved" }
  for (const command of [
    `bash -c 'echo "$@" # && exec "$@"' -- ~/.dlo/run %command%`,
    `bash -c 'printf "%s" "$@" # debug only && exec "$@"' -- ~/.dlo/run %command%`,
    `echo ok # ; ~/.dlo/run %command%`,
    `/usr/bin/time -f ~/.dlo/run %command%`,
    `/usr/bin/time -o ~/.dlo/run echo %command%`,
  ]) {
    fixture.live = command
    assert.equal((await request(getEvent, { appid: 620 })).managed, false)
    assert.equal(
      await restoreAppLaunchOptions(launchOptionsLifecycle, 620, profile, info),
      undefined,
    )
    assert.equal(fixture.live, command)
  }
  assert.deepEqual(fixture.writes, [])
})

for (const prefix of ["/usr/bin/time -p", "nice -n 5"]) {
  test(`${prefix} survives Set and reload and restores the original if the launcher disappears`, async () => {
    withApiOptions()
    const profile = { state: {}, originalLaunchOptions: "--saved" }
    fixture.settings.profiles[620] = profile
    const wrapper = `${prefix} ${info.COMMAND}`
    fixture.live = wrapper
    assert.equal((await request(getEvent, { appid: 620 })).managed, true)
    const result = await request(setEvent, { appid: 620, state: { fsr: true } })
    assert.equal(result.managed, true)
    const restored = await restoreAppLaunchOptions(
      launchOptionsLifecycle,
      620,
      profile,
      info,
    )
    await applyProfileLaunchOptions(
      launchOptionsLifecycle,
      620,
      profile,
      info,
      { steam: false },
      restored,
    )
    fixture.hasScript = false
    await actions.autoApplyIfEligible("620")
    assert.deepEqual(fixture.writes, ["--saved", wrapper, "--saved"])
  })
}

test("a forwarded launcher can be unloaded, resumed and recovered if missing", async () => {
  const wrapper = `bash -c 'exec "$@"' -- ~/.dlo/run %command%`
  const profile = { state: {}, originalLaunchOptions: "--saved" }
  fixture.settings.profiles[1] = profile
  fixture.live = wrapper
  fixture.release()
  const restored = await restoreAppLaunchOptions(
    launchOptionsLifecycle,
    1,
    profile,
    info,
  )
  assert.equal(fixture.live, "--saved")
  await applyProfileLaunchOptions(
    launchOptionsLifecycle,
    1,
    profile,
    info,
    { steam: false },
    restored,
  )
  assert.equal(fixture.live, wrapper)
  fixture.hasScript = false
  await actions.autoApplyIfEligible("1")
  assert.equal(fixture.live, "--saved")
  assert.equal(fixture.saves, 0)
  assert.deepEqual(fixture.writes, ["--saved", wrapper, "--saved"])
})

test("unknown inline wrappers and expansions cannot authorize capture, startup or dismount writes", async () => {
  const profile = { state: {}, originalLaunchOptions: "--saved" }
  fixture.settings.profiles[1] = profile
  fixture.release()
  for (const wrapper of [
    `bash -c 'exec "$@" ~/.dlo/run %command%' -- custom-wrapper`,
    `bash -c 'exec "$@" ~/.dlo/run "$0"' %command%`,
    `/usr/bin/time --unknown ~/.dlo/run %command%`,
    `nice -n invalid ~/.dlo/run %command%`,
    `bash -c 'exec /opt/custom-wrapper ~/.dlo/run "$@"' -- %command%`,
    `bash -e -c 'exec "$@"' ~/.dlo/run %command%`,
    `bash -c 'exec "\${@:1}"' -- bash -c 'exec ~/.dlo/run "$@"' -- %command%`,
    `bash -c 'exec "\${@:1}"' -- bash -c 'exec "/home/deck/.dlo/run" "$@"' -- %command%`,
    `bash -c 'shift; exec "$@"' -- ~/.dlo/run %command%`,
    `/opt/custom-wrapper ~/.dlo/run %command%`,
    `/opt/custom-wrapper bash -e -c 'exec ~/.dlo/run "$@"' -- %command%`,
    `bash -c 'exec ~/.dlo/run "\${@:1}"' -- %command%`,
  ]) {
    fixture.live = wrapper
    await actions.autoApplyIfEligible("1")
    await restoreAppLaunchOptions(launchOptionsLifecycle, 1, profile, info)
    await applyProfileLaunchOptions(
      launchOptionsLifecycle,
      1,
      { ...profile, originalLaunchOptions: wrapper },
      info,
      { steam: true },
    )
    assert.equal(fixture.live, wrapper)
  }
  assert.equal(fixture.saves, 0)
  assert.deepEqual(fixture.writes, [])
})

test("path mentions and lookalike executables are not managed commands", async () => {
  withApiOptions()
  for (const command of [
    "~/.dlo/run-other %command%",
    "OTHER=~/.dlo/run %command%",
    'bash -c \'DLO=~/.dlo/run; echo "$DLO"; exec "$@"\' -- %command%',
    'bash -c \'DLO=~/.dlo/run; printf "%s" "$DLO"; exec "$@"\' -- %command%',
    "example --path=/home/deck/.dlo/run %command%",
    "%command% ~/.dlo/run",
    'LABEL="use ~/.dlo/run for this" %command%',
    'echo "/home/deck/.dlo/run" && %command%',
    "env echo ~/.dlo/run %command%",
    `bash -c 'exec "$@"' -- echo ~/.dlo/run %command%`,
    `bash -c 'exec "$@" ~/.dlo/run %command%' -- echo`,
    `bash -c 'exec "$@"' -- bash -c 'printf "%s" ~/.dlo/run; exec "$@"' -- %command%`,
    `bash -c 'printf "%s" "$@"' -- bash -c 'exec ~/.dlo/run "$@"' -- %command%`,
    `env -S 'WINEDLLOVERRIDES=foo=n,b;bar=n,b echo' ~/.dlo/run %command%`,
    `env -S 'X=a;b' bash --noprofile -e -c 'echo ~/.dlo/run; exec "$@"' -- %command%`,
    `bash -e -c 'printf "%s" ~/.dlo/run "$@"; exec "$@"' -- %command%`,
    "echo ~/.dlo/run&&wrapper %command%",
    `bash -c 'echo ~/.dlo/run && exec "$@"' -- %command%`,
    `bash -c 'echo ~/.dlo/run' && %command%`,
    `bash -c 'env -S echo ~/.dlo/run "$@"; exec "$@"' -- %command%`,
    `bash -c 'env --split-string echo ~/.dlo/run "$@"; exec "$@"' -- %command%`,
    `bash -c 'env -u LD_PRELOAD echo ~/.dlo/run "$@"' -- %command%`,
    `bash -c 'echo ~/.dlo/run "$1"; exec "$@"' -- %command%`,
    `bash -c 'printf "%s" ~/.dlo/run "\${@}"; exec "$@"' -- %command%`,
    `bash -c 'echo mangohud ~/.dlo/run "$@"; exec "$@"' -- %command%`,
  ]) {
    fixture.live = command
    assert.equal(
      (await request(getEvent, { appid: 620 })).managed,
      false,
      command,
    )
    const result = await request(setEvent, { appid: 620, state: { fsr: true } })
    assert.equal(result.managed, true, command)
    assert.equal(fixture.settings.profiles[620].originalLaunchOptions, command)
    assert.equal(fixture.live, info.COMMAND)
  }
})

test("Get and Get All exclude pending UI edits even if the save later fails", async () => {
  withApiOptions()
  const { settings } = fixture.services
  await settings.load()
  const gate = Promise.withResolvers()
  fixture.platform.saveSettings = () => gate.promise
  const editing = settings.update((draft) => {
    draft.launchOptions.push({ id: "pending", enableGlobally: true })
  })
  const failed = assert.rejects(editing, /rejected/)
  const all = await request(getAllEvent)
  const app = await request(getEvent, { appid: 620 })
  gate.reject(Error("rejected"))
  await failed
  assert.deepEqual(ids(all), ["fsr", "hud", "low", "high"])
  assert.deepEqual(ids(app), ["hud", "low"])
})

test("Set reports the confirmed selection while another UI edit is queued", async () => {
  withApiOptions()
  fixture.prefs.autoManageByScope.steam = false
  const { settings } = fixture.services
  const save = fixture.platform.saveSettings
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const second = Promise.withResolvers()
  fixture.platform.saveSettings = async (data) => {
    if (data.profiles[620].state.hud === false) await second.promise
    started.resolve()
    await release.promise
    await save(data)
  }
  const setting = request(setEvent, { appid: 620, state: { fsr: true } })
  await started.promise
  settings.actions.setAppLaunchOptionState("620", "hud", false)
  release.resolve()
  const result = await setting
  assert.deepEqual(ids(result), ["fsr", "hud", "low"])
  second.resolve()
  await settings.flush()
  assert.deepEqual(ids(await request(getEvent, { appid: 620 })), ["fsr", "low"])
})

test("stalled history blocks management but not an unrelated Get", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  withApiOptions()
  fixture.live = "--before"
  const backup = Promise.withResolvers()
  const started = Promise.withResolvers()
  fixture.platform.saveBackup = () => {
    started.resolve()
    return backup.promise
  }
  const setting = request(setEvent, { appid: 620, state: { fsr: true } })
  await started.promise
  const get = await request(getEvent, { appid: 400 })
  assert.equal(get.ok, true)
  t.mock.timers.tick(5000)
  const set = await setting
  assert.equal(set.ok, false)
  assert.equal(set.settingsSaved, true)
  assert.equal(set.managed, null)
  assert.match(set.error, /Saving backup timed out/)
  backup.resolve()
  await settle()
  assert.equal(fixture.settings.profiles[620].originalLaunchOptions, "")
  assert.equal(fixture.live, "--before")
  assert.deepEqual(fixture.writes, [])
})

test("Set rejects the whole request if an option has a pending UI deletion", async () => {
  withApiOptions()
  const { settings } = fixture.services
  await settings.load()
  const gate = Promise.withResolvers()
  const save = fixture.platform.saveSettings
  fixture.platform.saveSettings = async (data) => {
    await gate.promise
    await save(data)
  }
  settings.actions.deleteLaunchOption("fsr")
  const setting = request(setEvent, {
    appid: 620,
    state: { hud: false, fsr: true },
  })
  await new Promise((resolve) => setImmediate(resolve))
  gate.resolve()
  const result = await setting
  await settings.flush()
  assert.equal(result.ok, false)
  assert.match(result.error, /fsr/)
  assert.equal(fixture.settings.profiles[620], undefined)
  assert.equal(fixture.saves, 1)
  assert.deepEqual(fixture.writes, [])
})

test("Set revalidates the full selection when a failed save removes an option on replay", async () => {
  withApiOptions()
  const { settings } = fixture.services
  await settings.load()
  const gate = Promise.withResolvers()
  const save = fixture.platform.saveSettings
  fixture.platform.saveSettings = async (data) => {
    await gate.promise
    if (data.launchOptions.some((item) => item.id === "fsr"))
      throw Error("rejected recreation")
    await save(data)
  }
  settings.actions.deleteLaunchOption("fsr")
  settings.actions.createLaunchOption({ id: "fsr", name: "FSR" })
  const rejected = assert.rejects(settings.flush(), /rejected recreation/)
  const setting = request(setEvent, {
    appid: 620,
    state: { hud: false, fsr: true },
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(settings.store.state.profiles[620].state.hud, false)
  gate.resolve()
  await rejected
  const result = await setting
  assert.equal(result.ok, false)
  assert.match(result.error, /fsr/)
  assert.equal(fixture.settings.profiles[620], undefined)
  assert.deepEqual(fixture.writes, [])
})

test("a stalled UI save and Set leave unrelated reads available and preserve same-app order", async () => {
  withApiOptions()
  const { settings } = fixture.services
  await settings.load()
  const gate = Promise.withResolvers()
  const save = fixture.platform.saveSettings
  fixture.platform.saveSettings = async (data) => {
    await gate.promise
    await save(data)
  }
  settings.actions.setAppOriginalLaunchOptions("400", "--pending")
  const setting = request(setEvent, { appid: 620, state: { fsr: true } })
  let read = false
  const same = request(getEvent, { appid: "620" }).then((result) => {
    read = true
    return result
  })
  const [all, other] = await Promise.all([
    request(getAllEvent),
    request(getEvent, { appid: 400 }),
  ])
  assert.equal(all.ok, true)
  assert.equal(other.ok, true)
  assert.equal(read, false)
  assert.equal(fixture.saves, 0)
  gate.resolve()
  assert.equal((await setting).ok, true)
  assert.ok(ids(await same).includes("fsr"))
})

test("Set cannot activate a new option before its creation is confirmed", async () => {
  withApiOptions()
  const { settings } = fixture.services
  await settings.load()
  const gate = Promise.withResolvers()
  const save = fixture.platform.saveSettings
  fixture.platform.saveSettings = async (data) => {
    await gate.promise
    await save(data)
  }
  settings.actions.createLaunchOption({ id: "new", name: "Pending" })
  const setting = request(setEvent, { appid: 620, state: { new: true } })
  await new Promise((resolve) => setImmediate(resolve))
  gate.resolve()
  const result = await setting
  await settings.flush()
  assert.equal(result.ok, false)
  assert.match(result.error, /unknown launch option ids: new/)
  assert.equal(fixture.settings.profiles[620], undefined)
  assert.deepEqual(fixture.writes, [])
})

test("the Decky log browser opens the configured directory and reads the resolved log", async () => {
  fixture.pick = (type, root, ...rest) => {
    assert.equal(type, "file")
    assert.equal(root, "/logs")
    assert.deepEqual(rest[3], ["log"])
    return { realpath: "/logs/real.log", path: "link" }
  }
  const path = await fixture.platform.pickLogFile()
  assert.equal(path, "/logs/real.log")
  assert.deepEqual(await fixture.platform.readLogFile(path), {
    path,
    content: "log text",
    truncated: false,
  })
})

for (const wrapper of [
  "taskset -c 0-3",
  "/usr/bin/taskset --cpu-list 0,2",
  "taskset 0xf",
  "/usr/bin/ionice -c 2 -n 0",
  "ionice --class=idle",
]) {
  test(`${wrapper} keeps the launcher through Get, Set, reload and missing-launcher recovery`, async () => {
    withApiOptions()
    const profile = { state: {}, originalLaunchOptions: "--saved" }
    fixture.settings.profiles[620] = profile
    const command = wrapper + " " + info.COMMAND
    fixture.live = command
    assert.equal((await request(getEvent, { appid: 620 })).managed, true)
    assert.equal(
      (await request(setEvent, { appid: 620, state: { fsr: true } })).managed,
      true,
    )
    const restored = await restoreAppLaunchOptions(
      launchOptionsLifecycle,
      620,
      profile,
      info,
    )
    await applyProfileLaunchOptions(
      launchOptionsLifecycle,
      620,
      profile,
      info,
      { steam: false },
      restored,
    )
    fixture.hasScript = false
    await actions.autoApplyIfEligible("620")
    assert.deepEqual(fixture.writes, ["--saved", command, "--saved"])
  })
}

test("scheduler query flags and HOME mentions cannot authorize destructive writes", async () => {
  withApiOptions()
  const profile = { state: {}, originalLaunchOptions: "--saved" }
  fixture.settings.profiles[620] = profile
  for (const value of [
    "taskset -p " + info.COMMAND,
    "ionice -p " + info.COMMAND,
    'bash -c \'exec "$HOME/.dlo/run" "$@"\' -- %command%',
    'bash -c \'exec "${HOME}/.dlo/run" "$@"\' -- %command%',
  ]) {
    fixture.live = value
    assert.equal((await request(getEvent, { appid: 620 })).managed, false)
    await actions.autoApplyIfEligible("620")
    assert.equal(
      await restoreAppLaunchOptions(launchOptionsLifecycle, 620, profile, info),
      undefined,
    )
    assert.equal(fixture.live, value)
  }
  assert.equal(fixture.saves, 0)
  assert.deepEqual(fixture.writes, [])
  fixture.live = 'bash -c \'echo "$HOME/.dlo/run"; exec "$@"\' -- %command%'
  await actions.autoApplyIfEligible("620")
  assert.equal(fixture.live, info.COMMAND)
})

test("unresolved launcher references cannot become their own Original", async () => {
  withApiOptions()
  const profile = { state: {}, originalLaunchOptions: "--saved" }
  fixture.settings.profiles[620] = profile
  const backups = []
  fixture.platform.saveBackup = async (_, command) => backups.push(command)
  for (const command of [
    "~/.dlo/run>~/game.log %command%",
    "/home/deck/.dlo/run>>log %command%",
    "bash -c 'exec ~/.dlo/run %command%>/tmp/dlo.log 2>&1'",
    "bash -c 'set -- %command%; exec ~/.dlo/run \"$@\"'",
    "bash -c 'args=(%command%); exec ~/.dlo/run \"${args[@]}\"'",
    'bash -c \'cmd=(~/.dlo/run "$@"); exec "${cmd[@]}"\' -- %command%',
    'bash -c \'DLO=~/.dlo/run; exec "${DLO:?}" "$@"\' -- %command%',
    'bash -c \'exec "${DLO:-$HOME/.dlo/run}" "$@"\' -- %command%',
    'bash -c \'DLO=~/.dlo/run; exec "$DLO" "$@"\' -- %command%',
    'bash -c \'DLO="/home/deck/.dlo/run"; exec "${DLO}" "$@"\' -- %command%',
    'DLO=~/.dlo/run; "$DLO" %command%',
    "(~/.dlo/run %command%)",
    "prepare && (/home/deck/.dlo/run %command%)",
    `bash -c 'exec "$HOME"/.dlo/run "$@"' -- %command%`,
    `bash -c 'exec "\${HOME}"/.dlo/run "$@"' -- %command%`,
    `"/home/deck"/.dlo/run %command%`,
  ]) {
    fixture.live = command
    const observed = Promise.withResolvers()
    const stop = fixture.store.subscribeApp("620", observed.resolve)
    const snapshot = await observed.promise
    stop()
    assert.equal(snapshot.status, "unknown", command)
    await assert.rejects(actions.applyManagedCommand(snapshot), /Cannot apply/)
    assert.equal((await request(getEvent, { appid: 620 })).managed, false)
    const result = await request(setEvent, { appid: 620, state: { fsr: true } })
    assert.equal(result.ok, true)
    assert.equal(result.managed, false)
    await actions.autoApplyIfEligible("620")
    await applyProfileLaunchOptions(
      launchOptionsLifecycle,
      620,
      { ...profile, originalLaunchOptions: command },
      info,
      { steam: true },
    )
    assert.equal(
      await restoreAppLaunchOptions(launchOptionsLifecycle, 620, profile, info),
      undefined,
    )
    assert.equal(fixture.live, command)
    assert.equal(
      fixture.settings.profiles[620].originalLaunchOptions,
      "--saved",
    )
  }
  assert.deepEqual(backups, [])
  assert.deepEqual(fixture.writes, [])
})

for (const shortcut of [false, true]) {
  test(`setter-only acknowledgement restores the open page's Revert control (shortcut=${shortcut})`, async (t) => {
    fixture.release()
    fixture.nonSteam = shortcut
    fixture.live = "--before"
    fixture.prefs.launchOptionSort = "global-active"
    fixture.prefs.autoManageByScope = { steam: false, "steam-non-steam": false }
    const register = SteamClient.Apps.RegisterForAppDetails
    let acknowledge
    SteamClient.Apps.RegisterForAppDetails = (id, callback) => {
      acknowledge = callback
      return register(id, callback)
    }
    SteamClient.Apps.SetAppLaunchOptions = (_, value) => {
      fixture.live = value
      const reply = acknowledge
      queueMicrotask(() =>
        reply(
          shortcut
            ? { strShortcutExe: "/bin/game", strShortcutLaunchOptions: value }
            : { strLaunchOptions: value },
        ),
      )
    }
    const notes = []
    const { api } = startMachine(t, appLaunchOptionsMachine, connect, {
      appId: "620",
      settings: fixture.services.settings,
      preferences: { state: fixture.prefs, subscribe: () => () => {} },
      store: fixture.store,
      platform: fixture.platform,
      sync: actions,
      onNotify: (note) => notes.push(note),
    })
    await settle()
    assert.equal(api().showApply, true)
    api().apply()
    await settle()
    assert.equal(notes.at(-1)?.tone, "success")
    assert.equal(api().snapshot.isAuthoritative, true)
    assert.equal(api().showRevert, true)
    assert.equal(api().canManuallyChange, true)
    api().revert()
    await settle()
    assert.equal(notes.at(-1)?.title, "App launch options reverted")
    assert.equal(fixture.settings.profiles[620].originalLaunchOptions, "")
    assert.equal(fixture.live, "--before")
    assert.equal(api().showApply, true)
  })
}

for (const landed of [true, false]) {
  test(`unacknowledged Apply refreshes the open subscriber (landed=${landed})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    withApiOptions()
    fixture.live = "--before"
    fixture.prefs.autoManageByScope.steam = false
    const snapshots = []
    const stop = fixture.store.subscribeApp("620", (s) => snapshots.push(s))
    t.after(stop)
    await new Promise((resolve) => setImmediate(resolve))
    SteamClient.Apps.SetAppLaunchOptions = (_, value) => {
      if (landed) fixture.live = value
    }
    const applying = assert.rejects(
      actions.applyManagedCommand(snapshots.at(-1)),
      /verified/,
    )
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(snapshots.at(-1).isAuthoritative, false)
    t.mock.timers.tick(5000)
    await applying
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(snapshots.at(-1).isAuthoritative, true)
    assert.equal(
      snapshots.at(-1).currentCommand,
      landed ? info.COMMAND : "--before",
    )
    assert.equal(snapshots.at(-1).status, landed ? "managed" : "unmanaged")
  })
}
