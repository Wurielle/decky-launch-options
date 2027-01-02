import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import vm from "node:vm"
import { createLaunchOptionsCore } from "launch-options-core"
import * as dloCommand from "launch-options-core/dlo-command"
import { beforeEach, test } from "node:test"
import ts from "typescript"
import { createLaunchOptionsSyncService } from "launch-options-core/launch-options-sync-service"
import { createSettingsService } from "launch-options-core/settings-service"
import {
  appLaunchOptionsMachine,
  connectAppLaunchOptions,
} from "launch-options-core/machines"
import { startMachine } from "launch-options-core/testing/machine"
import { appPage } from "./e2e/advanced-page.mjs"
import { resolveGame } from "./e2e/fixture.mjs"
import { portal } from "./e2e/launches.mjs"

const compile = (file) =>
  ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText
const entrySource = compile(new URL("../src/index.tsx", import.meta.url))
const legacySource = compile(
  new URL("../src/legacy-recovery.ts", import.meta.url),
)
const utilitySource = compile(
  new URL("../src/adapters/decky/steam.ts", import.meta.url),
)
const info = {
  COMMAND: "~/.dlo/run %command%",
  SHORT_SH_COMMAND_PATH: "~/.dlo/run",
  FULL_SH_COMMAND_PATH: "/home/deck/.dlo/run",
}
const settings = { profiles: { 1: { state: {}, originalLaunchOptions: "" } } }
const never = new Promise(() => {})
const flush = () => new Promise((resolve) => setImmediate(resolve))
let window, current, listeners, writes, heldWrites

beforeEach(() => {
  window = new EventTarget()
  window.App = {
    m_CurrentUser: { strSteamID: String(76561197960265728n + 42n) },
  }
  current = info.COMMAND
  listeners = new Set()
  writes = []
  heldWrites = undefined
})

// Execute the real entry point and Steam helpers in a fresh bundle context on
// every reload, sharing only the same browser window and live Steam field.
function mount({
  account = 42,
  dialogs = [],
  hints = [],
  backendInfo = async () => ({ ...info, ACTIVE_USER: account }),
  isCurrent = () => true,
  readShortcut = async () => current,
  loadSettings,
  service,
  shortcut = true,
  settingsReady = Promise.resolve(settings),
  infoReady = Promise.resolve(info),
  shellReady = Promise.resolve(true),
  persisted,
  runForProfile,
  preferences = {
    state: { autoManageByScope: { steam: false, "steam-non-steam": false } },
  },
  deferDetails,
  setterOnly = false,
  events = [],
  routes = [],
} = {}) {
  let saved
  let delivering
  const details = () =>
    shortcut
      ? { strShortcutExe: "/bin/game", strShortcutLaunchOptions: current }
      : { strLaunchOptions: current }
  const platformAdapter = {
    account: account ?? undefined,
    awaitingLogin: account === null,
    loadSettings: () => settingsReady,
    readShortcut,
    observeInfo(notify) {
      let active = true
      infoReady.then((value) => {
        if (active)
          notify(
            (platformAdapter.cachedInfo = {
              ACTIVE_USER: platformAdapter.account,
              ...value,
            }),
          )
      })
      return () => {
        active = false
      }
    },
  }
  const context = vm.createContext({
    window,
    console,
    Promise,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    CustomEvent,
    SteamClient: {
      Apps: {
        RegisterForAppDetails(_appid, callback) {
          listeners.add(callback)
          ;(deferDetails ?? queueMicrotask)(() => {
            if (listeners.has(callback)) {
              delivering = callback
              callback(details())
            }
          })
          return {
            unregister() {
              listeners.delete(callback)
            },
          }
        },
        SetAppLaunchOptions(appid, value) {
          const setter = delivering
          writes.push({ appid, value })
          const publish = () => {
            current = value
            queueMicrotask(() => {
              for (const callback of setterOnly ? [setter] : listeners)
                callback(details())
            })
          }
          if (heldWrites) heldWrites.push(publish)
          else publish()
        },
      },
    },
  })
  const utilityExports = {}
  vm.runInContext(`(function(exports, require){${utilitySource}\n})`, context)(
    utilityExports,
    (name) => {
      assert.equal(name, "launch-options-core/dlo-command")
      return dloCommand
    },
  )
  const storeAdapter = new utilityExports.SteamDeckyStoreAdapter(
    {
      isLauncherReady: () =>
        typeof shellReady === "function" ? shellReady() : shellReady,
      getInfo: () => infoReady,
      readShortcut,
    },
    isCurrent,
  )
  const settingsService = service ?? {
    queryClient: {
      mount: () => events.push("mount"),
      unmount: () => events.push("unmount"),
    },
    load: () =>
      settingsReady.then((value) => (saved ??= structuredClone(value))),
    persisted: persisted ?? (() => saved),
    restorableProfiles: () => settingsService.persisted()?.profiles,
    store: {
      subscribe: () => () => {},
      get state() {
        return settingsService.persisted()
      },
    },
    actions: {
      getAppDisableAutoManageLaunchOptions: (id) =>
        !!saved.profiles[id]?.disableAutoManageLaunchOptions,
      getAppOriginalLaunchOptions: (id) =>
        saved.profiles[id]?.originalLaunchOptions ?? "",
    },
    update: async (edit) => edit(saved),
    saveBackup: async () => {},
    dispose() {},
  }
  const sync = createLaunchOptionsSyncService(
    storeAdapter,
    settingsService,
    preferences,
    () => storeAdapter.lifecycle.active,
  )
  if (runForProfile) sync.runForProfile = runForProfile
  const modules = {
    "react/jsx-runtime": { jsx: (...args) => args },
    "@decky/ui": {
      staticClasses: {},
      showModal: (...args) => dialogs.push(args),
    },
    "./api": { get_info: backendInfo },
    "./legacy-recovery": {},
    "@decky/api": {
      toaster: { toast: (message) => hints.push(message) },
      definePlugin: (fn) => fn,
      routerHook: {
        addRoute(_path, render) {
          routes.push(render)
        },
        removeRoute() {},
        removePatch() {},
      },
    },
    "react-icons/fa": {},
    "launch-options-core/shared": {
      batchCreateLaunchOptionsEventType: "batch",
      importRecipeEventType: "import",
      routes: {
        recipeStore() {},
        recipeStores() {},
        appLaunchOptions() {},
        launchOptionsManagerItem() {},
        environmentVariableMergesManagerItem() {},
      },
    },
    "./components/plugin-provider": { PluginProvider: "PluginProvider" },
    "./components/batch-add-launch-options": {
      batchCreateLaunchOptions: (data) => events.push(["batch", data]),
      importRecipe: (data) => events.push(["import", data]),
    },
    "./patches/context-menu": { default: () => ({ unpatch() {} }) },
    "./patches/library-app": { libraryAppPatch: () => [] },
    "./adapters/decky": utilityExports,
    "./app-launch-options-api": { registerAppLaunchOptionsApi: () => () => {} },
    "./stores": {
      createPluginServices: () => ({
        presetPersistence: {
          start: () => events.push("restore presets"),
          save: () => events.push("save presets"),
          stop: () => events.push("stop presets"),
        },
        sync,
        settings: settingsService,
        preferences,
        platform: platformAdapter,
        store: storeAdapter,
        lifecycle: storeAdapter.lifecycle,
      }),
    },
  }
  if (loadSettings) {
    // Exercise the real service factory with a new pair of adapters per call.
    const stores = compile(new URL("../src/stores.ts", import.meta.url))
    const dependencies = {
      "launch-options-core": { createLaunchOptionsCore },
      "./queries/preset-persistence": {
        createPresetPersistence: (client) => ({
          client,
          start() {},
          save() {},
          stop() {},
        }),
      },
      "./adapters/decky": {
        createDeckyAdapters: () => ({
          platformAdapter: {
            ...platformAdapter,
            loadSettings,
            preferences: { load: () => ({}) },
          },
          storeAdapter: new utilityExports.SteamDeckyStoreAdapter({
            isLauncherReady: async () => true,
          }),
        }),
      },
    }
    modules["./stores"] = {}
    vm.runInContext(`(function(exports,require){${stores}\n})`, context)(
      modules["./stores"],
      (name) => dependencies[name],
    )
  }
  const exports = {}
  vm.runInContext(`(function(exports,require){${legacySource}\n})`, context)(
    modules["./legacy-recovery"],
    (name) => modules[name] ?? {},
  )
  vm.runInContext(`(function(exports,require){${entrySource}\n})`, context)(
    exports,
    (name) => modules[name] ?? {},
  )
  return {
    ...exports.default(),
    reload: exports.default,
    sync,
    storeAdapter,
    platformAdapter,
    settingsService,
  }
}

test("the same plugin factory reloads settings and late dismount cannot retire the new instance", async () => {
  const routes = []
  let reads = 0
  const first = mount({
    routes,
    loadSettings: async () => ({ launchOptions: [{ id: String(++reads) }] }),
  })
  const old = first.content[1].services
  await flush()
  assert.equal(old.settings.persisted().launchOptions[0].id, "1")
  const firstRouteCount = routes.length
  first.onDismount()
  const second = first.reload()
  const fresh = second.content[1].services
  await flush()
  assert.equal(reads, 2)
  assert.equal(fresh.settings.persisted().launchOptions[0].id, "2")
  assert.equal(routes.length, firstRouteCount * 2)
  for (const route of routes.slice(0, firstRouteCount))
    assert.equal(route()[1].services, old)
  for (const route of routes.slice(firstRouteCount))
    assert.equal(route()[1].services, fresh)
  assert.equal(fresh.presetPersistence.client, fresh.settings.queryClient)
  assert.notEqual(fresh.presetPersistence, old.presetPersistence)
  assert.equal(old.settings.isActive(), false)
  assert.equal(old.lifecycle.active, false)
  for (const key of [
    "settings",
    "sync",
    "preferences",
    "store",
    "platform",
    "lifecycle",
  ])
    assert.notEqual(old[key], fresh[key])
  const handoff = window.dloLaunchOptionsRestored
  first.onDismount()
  assert.equal(window.dloLaunchOptionsRestored, handoff)
  assert.equal(window.hasDeckyLaunchOptions, true)
  assert.equal(fresh.settings.isActive(), true)
  assert.equal(fresh.lifecycle.active, true)
  second.onDismount()
})

test("plugin roots share the provider and recipe listeners follow the plugin lifetime", async () => {
  const routes = []
  const events = []
  const plugin = mount({ routes, events })
  assert.equal(routes.length, 5)
  for (const root of [plugin.content, ...routes.map((render) => render())]) {
    assert.equal(root[0], "PluginProvider")
    assert.equal(root[1].services, plugin.content[1].services)
  }

  const options = [{ name: "Example" }]
  const recipe = { launchOptions: options }
  const dispatch = () => {
    window.dispatchEvent(new CustomEvent("batch", { detail: options }))
    window.dispatchEvent(new CustomEvent("import", { detail: recipe }))
  }
  dispatch()
  plugin.onDismount()
  await restoredWithinTurn()
  dispatch()
  assert.deepEqual(events, [
    "mount",
    "restore presets",
    ["batch", options],
    ["import", recipe],
    "save presets",
    "stop presets",
    "unmount",
  ])
})

function manualHandoff() {
  window.dloRestorationAccount = 42
  window.dloLaunchOptionsRestored = Promise.resolve({
    1: { originalLaunchOptions: "", managedLaunchOptions: info.COMMAND },
  })
  current = ""
}

for (const account of [42, 43]) {
  test(`late sign-in to account ${account} only resumes its own manual handoff`, async () => {
    manualHandoff()
    window.dloRestorationAccount = 42
    const gate = Promise.withResolvers()
    const plugin = mount({ account: null, settingsReady: gate.promise })
    plugin.platformAdapter.account = account
    plugin.platformAdapter.awaitingLogin = false
    gate.resolve(settings)
    await flush()
    assert.equal(current, account === 42 ? info.COMMAND : "")
    plugin.onDismount()
    await restoredWithinTurn()
  })
}

for (const account of [42, 43]) {
  test(`a successful panel retry after unsigned startup only resumes account ${account}'s own handoff`, async () => {
    manualHandoff()
    window.dloRestorationAccount = 42
    let signedIn = false
    const service = createSettingsService({
      loadSettings: async () => {
        if (!signedIn)
          throw new Error("Library changed. Reload before editing.")
        return structuredClone(settings)
      },
    })
    const plugin = mount({ account: null, service })
    await flush()
    assert.equal(service.persisted(), undefined)
    assert.deepEqual(writes, [])
    signedIn = true
    plugin.platformAdapter.account = account
    plugin.platformAdapter.awaitingLogin = false
    await service.load()
    await flush()
    assert.equal(current, account === 42 ? info.COMMAND : "")
    await service.load()
    await flush()
    assert.equal(writes.length, account === 42 ? 1 : 0)
    plugin.onDismount()
    await restoredWithinTurn()
  })
}

test("dismount while still unsigned preserves the previous account's handoff", async () => {
  manualHandoff()
  window.dloRestorationAccount = 42
  const plugin = mount({
    account: null,
    settingsReady: Promise.reject(new Error("Unsigned")),
  })
  await flush()
  plugin.onDismount()
  await restoredWithinTurn()
  assert.deepEqual(writes, [])
  const next = mount({ account: 42 })
  await flush()
  assert.equal(current, info.COMMAND)
  next.onDismount()
  await restoredWithinTurn()
})

test("a reload into another account ignores the previous manual restoration", async () => {
  manualHandoff()
  window.dloRestorationAccount = 42
  mount({ account: 43 })
  await flush()
  assert.deepEqual(writes, [])
  assert.equal(current, "")
})

test("dismount still waits for a Steam write that has already started", async () => {
  manualHandoff()
  heldWrites = []
  const first = mount()
  await flush()
  assert.equal(heldWrites.length, 1)
  first.onDismount()
  let finished = false
  window.dloLaunchOptionsRestored.then(() => {
    finished = true
  })
  await flush()
  assert.equal(finished, false)
  const [acknowledge] = heldWrites
  heldWrites = undefined
  acknowledge()
  await restoredWithinTurn()
  assert.equal(current, "")
  mount()
  await flush()
  assert.equal(current, info.COMMAND)
  assert.deepEqual(
    writes.map((write) => write.value),
    [info.COMMAND, "", info.COMMAND],
  )
})

test("Reset after a completed recovery is not undone by a later reload", async () => {
  manualHandoff()
  const first = mount()
  await flush()
  assert.equal(current, info.COMMAND)
  current = ""
  first.onDismount()
  const restored = await restoredWithinTurn()
  assert.deepEqual(Object.keys(restored), [])
  mount()
  await flush()
  assert.equal(current, "")
  assert.equal(writes.length, 1)
})

test("backend readiness arriving after dismount cannot write into the next instance", async () => {
  manualHandoff()
  let resolveSettings
  const settingsReady = new Promise((resolve) => {
    resolveSettings = resolve
  })
  const first = mount({ settingsReady })
  await flush()
  first.onDismount()
  await restoredWithinTurn()
  mount()
  await flush()
  assert.equal(current, info.COMMAND)
  const count = writes.length
  current = "--external"
  resolveSettings(settings)
  await flush()
  assert.equal(current, "--external")
  assert.equal(writes.length, count)
  assert.equal(listeners.size, 0)
})

async function restoredWithinTurn() {
  const pending = Symbol("pending")
  const value = await Promise.race([
    window.dloLaunchOptionsRestored,
    flush().then(() => pending),
  ])
  assert.notEqual(
    value,
    pending,
    "dismount must not wait for backend calls from a stopped plugin",
  )
  return value
}

for (const dependency of ["settingsReady", "infoReady", "shellReady"]) {
  test(`manual non-Steam Apply survives repeated reloads with a never-settling ${dependency}`, async () => {
    const first = mount()
    await flush()
    first.onDismount()
    await restoredWithinTurn()
    assert.equal(current, "")
    for (let i = 0; i < 10; i++) {
      const interrupted = mount({ [dependency]: never })
      await flush()
      interrupted.onDismount()
      await restoredWithinTurn()
    }
    mount()
    await flush()
    assert.equal(current, info.COMMAND)
    assert.equal(listeners.size, 0)
  })
}

test("dismount does not wait on recovery queued behind an unfinished settings save", async () => {
  manualHandoff()
  const gate = Promise.withResolvers()
  let queued
  const first = mount({
    runForProfile: (key, operation) => {
      queued = key
      return gate.promise.then(operation)
    },
  })
  await flush()
  assert.equal(queued, "1")
  first.onDismount()
  await restoredWithinTurn()
  gate.resolve()
  await flush()
  assert.deepEqual(writes, [])
  assert.equal(listeners.size, 0)
})

test("queued startup recovery rechecks the confirmed original after Apply", async () => {
  manualHandoff()
  const gate = Promise.withResolvers()
  let latest = settings
  const first = mount({
    runForProfile: (_, operation) => gate.promise.then(operation),
    persisted: () => latest,
  })
  await flush()
  latest = { profiles: { 1: { state: {}, originalLaunchOptions: "--newer" } } }
  gate.resolve()
  await flush()
  assert.deepEqual(writes, [])
  first.onDismount()
  await restoredWithinTurn()
})

const enabled = () => ({
  state: { autoManageByScope: { "steam-non-steam": true } },
})

async function snapshot(plugin, appid = "1") {
  const result = Promise.withResolvers()
  const stop = plugin.storeAdapter.subscribeApp(appid, (value) => {
    if (value.status !== "loading") result.resolve(value)
  })
  return result.promise.finally(stop)
}

const wrapped = `mangohud  ${info.COMMAND} --manual --save "Été 02"`
const legacyRecord = (original = "", command = wrapped) => ({
  1: { originalLaunchOptions: original, managedLaunchOptions: command },
})
const automatic = () => ({
  state: { autoManageByScope: { steam: true, "steam-non-steam": true } },
})

async function upgrade({
  original = "",
  command = wrapped,
  disabled = false,
  ...options
} = {}) {
  current = original
  window.dloLaunchOptionsRestored = Promise.resolve(
    legacyRecord(original, command),
  )
  const dialogs = [],
    hints = []
  const profile = {
    state: {},
    originalLaunchOptions: original,
    disableAutoManageLaunchOptions: disabled,
  }
  const plugin = mount({
    dialogs,
    hints,
    preferences: automatic(),
    settingsReady: Promise.resolve({ profiles: { 1: profile } }),
    ...options,
  })
  await flush()
  return {
    ...plugin,
    dialogs,
    hints,
    apply: async () => plugin.sync.applyManagedCommand(await snapshot(plugin)),
  }
}

for (const shortcut of [false, true]) {
  const app = shortcut ? "shortcut" : "game"
  for (const disabled of [true, false]) {
    for (const command of [info.COMMAND, wrapped, info.COMMAND + " --manual"]) {
      test(`silent legacy ${app} waits for unload and restores ${command} with opt-out=${disabled}`, async (t) => {
        t.mock.timers.enable({ apis: ["setTimeout"] })
        const gate = Promise.withResolvers()
        window.dloLaunchOptionsRestored = gate.promise
        const original = disabled
          ? ""
          : '  LANG=fr_FR.UTF-8 %command% --save "Été 02"  '
        const profile = {
          state: {},
          originalLaunchOptions: original,
          disableAutoManageLaunchOptions: disabled,
        }
        const hints = [],
          dialogs = []
        current = command
        const plugin = mount({
          shortcut,
          preferences: automatic(),
          dialogs,
          hints,
          settingsReady: Promise.resolve({ profiles: { 1: profile } }),
        })
        await flush()
        const visit = plugin.sync.autoApplyIfEligible("1")
        t.mock.timers.tick(5100)
        await flush()
        assert.deepEqual(writes, [])
        current = original
        gate.resolve(legacyRecord(original, command))
        await visit
        const shouldApply = !disabled || command !== info.COMMAND
        assert.equal(current, shouldApply ? command : original)
        assert.deepEqual(
          writes,
          shouldApply ? [{ appid: 1, value: command }] : [],
        )
        assert.deepEqual(hints, [])
        assert.deepEqual(dialogs, [])
        assert.deepEqual(
          plugin.settingsService.persisted().profiles[1],
          profile,
        )
        if (!shouldApply) {
          plugin.settingsService.persisted().profiles[1].disableAutoManageLaunchOptions = false
          await plugin.sync.autoApplyIfEligible("1")
          assert.deepEqual(writes, [{ appid: 1, value: command }])
        }
      })
    }
  }

  test(`custom ${app} restored once with global automation off and survives an owned reload`, async () => {
    const plugin = await upgrade({
      shortcut,
      preferences: { state: { autoManageByScope: {} } },
    })
    assert.deepEqual(writes, [{ appid: 1, value: wrapped }])
    plugin.onDismount()
    const handoff = await restoredWithinTurn()
    assert.equal(window.dloRestorationAccount, 42)
    assert.equal(handoff[1].managedLaunchOptions, wrapped)
    assert.equal(current, "")
    mount({ shortcut })
    await flush()
    assert.equal(current, wrapped)
    assert.deepEqual(plugin.dialogs, [])
    assert.deepEqual(plugin.hints, [])
  })

  test(`stale Apply cannot strip a legacy ${app} wrapper`, async () => {
    current = ""
    const gate = Promise.withResolvers()
    window.dloLaunchOptionsRestored = gate.promise
    const plugin = mount({ shortcut })
    const saving = plugin.sync.applyManagedCommand(await snapshot(plugin))
    await flush()
    assert.deepEqual(writes, [])
    gate.resolve(legacyRecord())
    await assert.rejects(saving, /changed or could not be verified/)
    assert.deepEqual(writes, [{ appid: 1, value: wrapped }])
  })
}

for (const command of [
  "gamescope -- " + info.COMMAND + " --manual",
  "gamemoderun " + info.FULL_SH_COMMAND_PATH + " %command% --save 'Été 02'",
  "mangohud --dlsym gamemoderun " + info.COMMAND + " --manual",
]) {
  test(`silent legacy recovery preserves ${command}`, async () => {
    const plugin = await upgrade({ command })
    assert.deepEqual(writes, [{ appid: 1, value: command }])
    assert.deepEqual(plugin.dialogs, [])
    assert.deepEqual(plugin.hints, [])
  })
}

for (const [kind, disk, allowed] of [
  ["current", "--old", true],
  ["unflushed", wrapped, true],
  ["missing", null, false],
  ["unrelated", "--different", false],
  ["malformed", false, false],
  ["unverified", undefined, false],
  ["unrelated wrapper", info.COMMAND, false],
]) {
  test(`legacy shortcut verifies ${kind} VDF before resuming`, async () => {
    const plugin = await upgrade({
      original: "--old",
      readShortcut: async () => disk,
    })
    await plugin.sync.autoApplyIfEligible("1")
    assert.equal(current, allowed ? wrapped : "--old")
    assert.deepEqual(writes, allowed ? [{ appid: 1, value: wrapped }] : [])
    assert.deepEqual(plugin.dialogs, [])
    assert.deepEqual(plugin.hints, [])
  })
}

for (const reason of [
  "field",
  "account",
  "Steam identity",
  "backend account",
  "saved original",
  "draft original",
  "launcher",
  "scope",
  "retired",
  "pending write",
  "conflict",
  "observed switch",
  "replacement",
  "unload",
]) {
  test(`legacy startup cannot write after changed ${reason} during readiness`, async () => {
    let account = 42,
      currentUser = true,
      calls = 0
    const gate = Promise.withResolvers()
    const plugin = await upgrade({
      backendInfo: async () => ({ ...info, ACTIVE_USER: account }),
      isCurrent: () => currentUser,
      shellReady: async () => ++calls === 1 || gate.promise,
    })
    assert.equal(calls, 2)
    if (reason === "field") current = "--my-edit"
    if (reason === "account") currentUser = false
    if (reason === "Steam identity")
      window.App.m_CurrentUser.strSteamID = String(76561197960265728n + 43n)
    if (reason === "backend account") account = 43
    if (reason === "saved original")
      plugin.platformAdapter.loadSettings = async () => ({
        profiles: { 1: { originalLaunchOptions: "--new" } },
      })
    if (reason === "draft original")
      plugin.settingsService.persisted().profiles[1].originalLaunchOptions =
        "--new"
    if (reason === "scope")
      for (const callback of listeners) callback({ strLaunchOptions: current })
    if (reason === "retired")
      plugin.storeAdapter.lifecycle.retiredHandoffs.add("1")
    if (reason === "pending write")
      plugin.settingsService.isWritePending = () => true
    if (reason === "conflict")
      plugin.settingsService.hasOriginalConflict = () => true
    if (reason === "observed switch")
      window.dloSteamUser = { id: 42, revision: 2 }
    if (reason === "replacement")
      window.dloLaunchOptionsRestored = Promise.resolve({})
    if (reason === "unload") plugin.onDismount()
    gate.resolve(reason !== "launcher")
    await flush()
    assert.deepEqual(writes, [])
    assert.deepEqual(plugin.dialogs, [])
    assert.deepEqual(plugin.hints, [])
  })
}

for (const shortcut of [false, true]) {
  for (const change of [
    "stable",
    "backend account",
    "saved Original",
    "launcher",
    ...(shortcut ? ["VDF"] : []),
  ]) {
    test(`late legacy setter registration rechecks ${change} for ${shortcut ? "shortcut" : "game"}`, async () => {
      let registration = 0,
        deliver,
        account = 42,
        disk = "",
        ready = true
      const plugin = await upgrade({
        shortcut,
        backendInfo: async () => ({ ...info, ACTIVE_USER: account }),
        readShortcut: async () => disk,
        shellReady: async () => ready,
        deferDetails: (callback) => {
          if (++registration === 2) deliver = callback
          else queueMicrotask(callback)
        },
      })
      assert.equal(registration, 2)
      assert.deepEqual(writes, [])
      if (change === "backend account") account = 43
      if (change === "saved Original")
        plugin.platformAdapter.loadSettings = async () => ({
          profiles: { 1: { originalLaunchOptions: "--edited" } },
        })
      if (change === "VDF") disk = "--unrelated"
      if (change === "launcher") ready = false
      deliver()
      await flush()
      assert.deepEqual(
        writes,
        change === "stable" ? [{ appid: 1, value: wrapped }] : [],
      )
      assert.equal(listeners.size, 0)
      assert.deepEqual(plugin.hints, [])
      assert.deepEqual(plugin.dialogs, [])
    })
  }
}

for (const change of ["transient edit", "scope", "timeout", "dismount"]) {
  test(`legacy recheck vetoes a ${change} during final backend verification`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const gate = Promise.withResolvers()
    let checks = 0
    const verified = { ...info, ACTIVE_USER: 42 }
    const plugin = await upgrade({
      shortcut: false,
      backendInfo: async () => (++checks === 2 ? gate.promise : verified),
    })
    assert.equal(checks, 2)
    if (change === "transient edit" || change === "scope") {
      for (const publish of listeners) {
        publish(
          change === "scope"
            ? { strShortcutExe: "game", strShortcutLaunchOptions: "" }
            : { strLaunchOptions: "--edit" },
        )
        publish({ strLaunchOptions: "" })
      }
    }
    if (change === "timeout") t.mock.timers.tick(5001)
    if (change === "dismount") plugin.onDismount()
    gate.resolve(verified)
    await flush()
    assert.deepEqual(writes, [])
    assert.equal(listeners.size, 0)
  })
}

test("legacy profiles share fresh verification without reusing a stale snapshot", async () => {
  const profiles = {},
    records = {}
  for (let id = 1; id <= 30; id++) {
    profiles[id] = settings.profiles[1]
    records[id] = legacyRecord()[1]
  }
  current = ""
  window.dloLaunchOptionsRestored = Promise.resolve(records)
  let identities = 0,
    loads = 0
  const plugin = mount({
    shortcut: false,
    settingsReady: Promise.resolve({ profiles }),
    backendInfo: async () => {
      identities++
      return { ...info, ACTIVE_USER: 42 }
    },
  })
  plugin.platformAdapter.loadSettings = async () => {
    loads++
    return { profiles }
  }
  await flush()
  assert.equal(identities, 2)
  assert.equal(loads, 2)
  assert.equal(writes.length, 30)
})

test("unclaimed commands never transfer from signed-out takeover to a later login", async () => {
  current = ""
  delete window.App.m_CurrentUser
  window.dloLaunchOptionsRestored = Promise.resolve(legacyRecord())
  const gate = Promise.withResolvers()
  const plugin = mount({
    account: null,
    preferences: automatic(),
    settingsReady: gate.promise,
  })
  window.App.m_CurrentUser = { strSteamID: String(76561197960265728n + 42n) }
  plugin.platformAdapter.account = 42
  plugin.platformAdapter.awaitingLogin = false
  gate.resolve(settings)
  await flush()
  await plugin.sync.autoApplyIfEligible("1")
  assert.deepEqual(writes, [])
  plugin.onDismount()
  assert.equal((await restoredWithinTurn())[1], undefined)
})

test("a stale field remains untouched by startup or API and fresh explicit Apply keeps its normal behavior", async () => {
  current = "--external"
  window.dloLaunchOptionsRestored = Promise.resolve(legacyRecord())
  const plugin = mount({ preferences: automatic() })
  await flush()
  const observed = []
  await plugin.sync.autoApplyIfEligible("1", (value) => observed.push(value))
  assert.deepEqual(observed, ["--external"])
  assert.deepEqual(writes, [])
  const backups = []
  plugin.settingsService.saveBackup = async (id, value) =>
    backups.push([id, value])
  await plugin.sync.applyManagedCommand(await snapshot(plugin))
  assert.deepEqual(backups, [["1", "--external"]])
  assert.deepEqual(writes, [{ appid: 1, value: info.COMMAND }])
})

test("legacy upgrade checks the live field in the setter after the fresh account read", async () => {
  const gate = Promise.withResolvers()
  const plugin = await upgrade({ backendInfo: () => gate.promise })
  current = "--external"
  gate.resolve({ ...info, ACTIVE_USER: 42 })
  await flush()
  await plugin.sync.autoApplyIfEligible("1")
  assert.deepEqual(writes, [])
})

test("legacy verification times out and late results cannot write", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const gate = Promise.withResolvers()
  const plugin = await upgrade({ backendInfo: () => gate.promise })
  t.mock.timers.tick(5100)
  await flush()
  gate.resolve({ ...info, ACTIVE_USER: 42 })
  await flush()
  assert.deepEqual(writes, [])
  assert.equal(listeners.size, 0)
  assert.equal((await plugin.apply()).currentLaunchOptions, info.COMMAND)
})

for (const command of [
  info.COMMAND + "; echo x",
  "foo " + info.COMMAND,
  "sh -c 'echo' " + info.COMMAND,
  info.COMMAND + " $(date)",
  info.COMMAND + "\nrm",
  info.COMMAND + " %command%",
  "bad",
  info.COMMAND + " 'unterminated",
  "/tmp/.dlo/run %command%",
  "LD_PRELOAD=evil " + info.COMMAND,
]) {
  test(`untrusted legacy command stays untouched: ${JSON.stringify(command)}`, async () => {
    const plugin = await upgrade({ command })
    await plugin.sync.autoApplyIfEligible("1")
    assert.deepEqual(writes, [])
    assert.deepEqual(plugin.dialogs, [])
    assert.deepEqual(plugin.hints, [])
    assert.equal((await plugin.apply()).currentLaunchOptions, info.COMMAND)
  })
}

for (const reason of [
  "scope metadata",
  "missing profile",
  "launcher missing",
  "inactive account",
  "wrong owner",
  "inactive UI",
  "different Original",
  "accessor",
  "malformed",
]) {
  test(`no legacy restoration for ${reason}`, async () => {
    current = ""
    const hints = [],
      dialogs = []
    const records = legacyRecord()
    if (reason === "scope metadata") records[1].autoManageScopeId = "steam"
    if (reason === "wrong owner") window.dloRestorationAccount = 43
    if (reason === "inactive UI") delete window.App.m_CurrentUser
    if (reason === "different Original")
      records[1].originalLaunchOptions = "--other"
    if (reason === "accessor")
      Object.defineProperty(records[1], "managedLaunchOptions", {
        get: () => wrapped,
      })
    if (reason === "malformed") records[1].originalLaunchOptions = null
    window.dloLaunchOptionsRestored = Promise.resolve(records)
    mount({
      hints,
      dialogs,
      settingsReady: Promise.resolve(
        reason === "missing profile" ? { profiles: {} } : settings,
      ),
      shellReady: Promise.resolve(reason !== "launcher missing"),
      isCurrent: () => reason !== "inactive account",
    })
    await flush()
    assert.deepEqual(hints, [])
    assert.deepEqual(dialogs, [])
    assert.deepEqual(writes, [])
  })
}

for (const bad of ["rejected", "stalled", "invalid"]) {
  test(`a ${bad} previous unload fails closed without poisoning the queue or next reload`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    current = ""
    window.dloLaunchOptionsRestored =
      bad === "stalled"
        ? never
        : bad === "invalid"
          ? Promise.resolve(null)
          : Promise.reject(new Error("Legacy unload failed"))
    const hints = [],
      dialogs = []
    const plugin = mount({ preferences: automatic(), hints, dialogs })
    const visit = assert.rejects(
      plugin.sync.autoApplyIfEligible("1"),
      /could not be verified/,
    )
    await flush()
    t.mock.timers.tick(15001)
    await visit
    assert.deepEqual(writes, [])
    plugin.onDismount()
    await restoredWithinTurn()
    mount({ preferences: automatic(), hints, dialogs })
    await flush()
    assert.equal(current, info.COMMAND)
    assert.deepEqual(dialogs, [])
    assert.deepEqual(hints, [])
  })
}

test("page auto-apply cannot strip a wrapper while startup is waiting for metadata", async () => {
  const wrapper = "mangohud ~/.dlo/run %command%"
  current = wrapper
  const first = mount()
  await flush()
  first.onDismount()
  await restoredWithinTurn()
  assert.equal(current, "")
  const metadata = Promise.withResolvers()
  const second = mount({ infoReady: metadata.promise, preferences: enabled() })
  const applied = Promise.withResolvers()
  second.platformAdapter.observeInfo(() =>
    applied.resolve(second.sync.autoApplyIfEligible("1")),
  )
  metadata.resolve(info)
  await applied.promise
  await flush()
  assert.equal(current, wrapper)
  assert.deepEqual(
    writes.map(({ value }) => value),
    ["", wrapper],
  )
})

for (const visit of [false, true]) {
  test(`late launcher readiness restores the exact handoff with page open = ${visit}`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const wrapper = "mangohud ~/.dlo/run %command%"
    current = wrapper
    const first = mount()
    await flush()
    first.onDismount()
    await restoredWithinTurn()
    const gate = Promise.withResolvers()
    const second = mount({
      shellReady: gate.promise,
      preferences: visit ? enabled() : undefined,
    })
    await flush()
    second.settingsService.update = async () => assert.fail("duplicate capture")
    const applying = visit ? second.sync.autoApplyIfEligible("1") : undefined
    t.mock.timers.tick(5100)
    await flush()
    assert.equal(current, "")
    gate.resolve(true)
    await applying
    await flush()
    assert.equal(current, wrapper)
    assert.deepEqual(
      writes.map(({ value }) => value),
      ["", wrapper],
    )
  })
}

for (const late of ["before", "after"]) {
  test(`Reset retires the handoff if startup answers ${late} Reset`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    current = late === "before" ? info.COMMAND : "mangohud " + info.COMMAND
    const first = mount()
    await flush()
    first.onDismount()
    await restoredWithinTurn()
    assert.equal(current, "")
    const gate = Promise.withResolvers()
    let checks = 0
    const plugin = mount({
      shellReady: () => (++checks === 1 ? gate.promise : Promise.resolve(true)),
    })
    await flush()
    t.mock.timers.tick(5100)
    await flush()
    if (late === "before") {
      gate.resolve(true)
      await flush()
    } else await plugin.sync.applyManagedCommand(await snapshot(plugin))
    assert.equal(current, info.COMMAND)
    await plugin.sync.resetToEmpty(await snapshot(plugin))
    gate.resolve(true)
    await flush()
    assert.equal(current, "")
    plugin.onDismount()
    assert.deepEqual(Object.keys(await restoredWithinTurn()), [])
    mount()
    await flush()
    assert.equal(current, "")
    assert.deepEqual(
      writes.map(({ value }) => value),
      ["", info.COMMAND, ""],
    )
  })
}

test("a missed Steam callback keeps an unconsumed manual handoff for the next reload", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  manualHandoff()
  let calls = 0
  const first = mount({
    deferDetails(callback) {
      if (++calls > 1) queueMicrotask(callback)
    },
  })
  await flush()
  t.mock.timers.tick(5000)
  await flush()
  first.onDismount()
  const restored = await restoredWithinTurn()
  assert.equal(restored[1].managedLaunchOptions, info.COMMAND)
  mount()
  await flush()
  assert.equal(current, info.COMMAND)
})

test("manual startup acknowledged only to the setter refreshes an open page", async () => {
  const file = sharedFile("--old", true)
  file.gate.resolve()
  current = "--old"
  window.dloRestorationAccount = 42
  window.dloLaunchOptionsRestored = Promise.resolve({
    1: { originalLaunchOptions: current, managedLaunchOptions: info.COMMAND },
  })
  const ready = Promise.withResolvers()
  const plugin = mount({
    service: file.service(),
    shellReady: ready.promise,
    setterOnly: true,
  })
  const page = []
  const stop = plugin.storeAdapter.subscribeApp("1", (s) => page.push(s))
  await flush()
  assert.equal(page.at(-1).status, "unmanaged")
  ready.resolve(true)
  await flush()
  assert.equal(page.at(-1).isAuthoritative, true)
  assert.equal(page.at(-1).status, "managed")
  assert.equal(listeners.size, 1)
  await plugin.sync.revertToOriginal(page.at(-1))
  stop()
  assert.equal(listeners.size, 0)
  assert.equal(current, "--old")
})

test("startup checks for a newly observed Original conflict in the Steam callback", async () => {
  const file = sharedFile("--old")
  current = "--old"
  const service = file.service()
  let deliver
  mount({
    service,
    preferences: enabled(),
    deferDetails(callback) {
      deliver = callback
    },
  })
  await flush()
  service.actions.setAppOverrideCommandEnabled("1", true)
  const stale = assert.rejects(service.flush(), /changed externally/)
  await flush()
  file.replaceOriginal("--external")
  await service.load()
  assert.equal(service.hasOriginalConflict("1"), true)
  deliver()
  await flush()
  assert.deepEqual(writes, [])
  file.gate.resolve()
  await stale
  assert.equal(file.original(), "--external")
  service.dispose()
})

test("noncanonical profile keys cannot manage a Steam field at startup or unload", async () => {
  current = "--alias"
  const alias = { state: {}, originalLaunchOptions: current }
  const profiles = {
    1: {
      ...alias,
      originalLaunchOptions: "--real",
      disableAutoManageLaunchOptions: true,
    },
    "01": alias,
    "1e0": alias,
    0: alias,
    4294967296: alias,
    "other:1": alias,
  }
  let registrations = 0
  const plugin = mount({
    settingsReady: Promise.resolve({ profiles }),
    preferences: enabled(),
    deferDetails(callback) {
      registrations++
      queueMicrotask(callback)
    },
  })
  await flush()
  assert.equal(registrations, 1)
  assert.deepEqual(writes, [])
  assert.equal(plugin.storeAdapter.toProfileKey("01"), "1")
  current = info.COMMAND
  plugin.onDismount()
  const restored = await restoredWithinTurn()
  assert.equal(registrations, 2)
  assert.deepEqual(Object.keys(restored), ["1"])
  assert.deepEqual(writes, [{ appid: 1, value: "--real" }])
  assert.deepEqual(plugin.settingsService.persisted().profiles, profiles)
})

test("a completed Reset retires its own handoff while another profile is blocked", async () => {
  manualHandoff()
  const gate = Promise.withResolvers()
  const both = {
    profiles: { 1: settings.profiles[1], 2: settings.profiles[1] },
  }
  const first = mount({
    settingsReady: Promise.resolve(both),
    runForProfile: (id, operation) =>
      id === "2" ? gate.promise.then(operation) : operation(),
  })
  await flush()
  assert.equal(current, info.COMMAND)
  await first.sync.resetToEmpty(await snapshot(first))
  assert.equal(current, "")
  first.onDismount()
  assert.deepEqual(Object.keys(await restoredWithinTurn()), [])
  gate.resolve()
  mount()
  await flush()
  assert.equal(current, "")
  assert.deepEqual(
    writes.map(({ value }) => value),
    [info.COMMAND, ""],
  )
})

test("dismount waits for an issued manual Apply, restores it, and resumes it on reload", async () => {
  current = "--custom"
  const first = mount()
  await flush()
  heldWrites = []
  const applying = first.sync.applyManagedCommand(await snapshot(first))
  await flush()
  assert.equal(heldWrites.length, 1)
  first.onDismount()
  let finished = false
  window.dloLaunchOptionsRestored.then(() => {
    finished = true
  })
  await flush()
  assert.equal(finished, false)
  const [publish] = heldWrites
  heldWrites = undefined
  publish()
  await applying
  const restored = await restoredWithinTurn()
  assert.equal(restored[1].originalLaunchOptions, "--custom")
  assert.equal(current, "--custom")
  mount({ settingsReady: Promise.resolve(first.settingsService.persisted()) })
  await flush()
  assert.equal(current, info.COMMAND)
  assert.deepEqual(
    writes.map(({ value }) => value),
    [info.COMMAND, "--custom", info.COMMAND],
  )
})

test("slow Steam details do not consume the setter acknowledgement window", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  current = "--custom"
  let calls = 0
  let deliver
  const first = mount({
    deferDetails(callback) {
      if (++calls === 4) deliver = callback
      else queueMicrotask(callback)
    },
  })
  await flush()
  heldWrites = []
  const applying = first.sync.applyManagedCommand(await snapshot(first))
  await flush()
  t.mock.timers.tick(4950)
  deliver()
  await flush()
  assert.equal(heldWrites.length, 1)
  first.onDismount()
  let finished = false
  window.dloLaunchOptionsRestored.then(() => {
    finished = true
  })
  t.mock.timers.tick(151)
  await flush()
  assert.equal(finished, false)
  const [publish] = heldWrites
  heldWrites = undefined
  publish()
  await applying
  const restored = await restoredWithinTurn()
  assert.equal(restored[1].originalLaunchOptions, "--custom")
  assert.equal(current, "--custom")
  assert.deepEqual(
    writes.map(({ value }) => value),
    [info.COMMAND, "--custom"],
  )
})

for (const change of ["scope", "profile", "original"]) {
  test(`startup rechecks a changed ${change} when Steam delivers delayed details`, async () => {
    current = ""
    const preferences = enabled()
    const callbacks = []
    const plugin = mount({
      preferences,
      deferDetails: (callback) => callbacks.push(callback),
    })
    await flush()
    assert.equal(callbacks.length, 1)
    if (change === "scope")
      preferences.state = { autoManageByScope: { "steam-non-steam": false } }
    else {
      const profiles = plugin.settingsService.persisted().profiles
      profiles[1] = {
        ...profiles[1],
        ...(change === "profile"
          ? { disableAutoManageLaunchOptions: true }
          : { originalLaunchOptions: "--changed" }),
      }
    }
    callbacks[0]()
    await flush()
    assert.deepEqual(writes, [])
    assert.equal(current, "")
  })
}

for (const timedOut of [false, true]) {
  test(`fresh Decky bundles fence an old host write across reload (timeout=${timedOut})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const stores = compile(new URL("../src/stores.ts", import.meta.url))
    const factory = compile(new URL(import.meta.resolve("launch-options-core")))
    const gate = Promise.withResolvers()
    let file = null
    const calls = []
    async function bundle(id) {
      // Load distinct module state and adapter objects. Only window and the
      // host's storage survive a real Decky reload.
      const dependencies = {
        "./settings-service.ts": await import(
          `${import.meta.resolve("launch-options-core/settings-service")}?bundle=${id}-${timedOut}`
        ),
        "./preferences-store.ts":
          await import("launch-options-core/preferences-store"),
        "./launch-options-sync-service.ts": { createLaunchOptionsSyncService },
      }
      const core = {}
      vm.runInNewContext(`(function(exports, require){${factory}\n})`)(
        core,
        (name) => dependencies[name],
      )
      const modules = {
        "launch-options-core": core,
        "./adapters/decky": {
          createDeckyAdapters: () => ({
            storeAdapter: {
              lifecycle: { active: true },
              autoManageScopes: [],
              capabilities: {},
            },
            platformAdapter: {
              preferences: { load: () => ({}) },
              loadSettings: async () => structuredClone(file),
              async saveSettings(data) {
                calls.push(id)
                if (id === "old") await gate.promise
                file = structuredClone(data)
              },
            },
          }),
        },
        "./queries/preset-persistence": {
          createPresetPersistence: (client) => ({ client }),
        },
      }
      const exports = {}
      vm.runInNewContext(`(function(exports, require){${stores}\n})`, {
        window,
        console,
      })(exports, (name) => modules[name])
      const { settings, presetPersistence } = exports.createPluginServices()
      assert.equal(presetPersistence.client, settings.queryClient)
      t.after(() => settings.dispose())
      return settings
    }

    const old = await bundle("old")
    await old.load()
    old.actions.setAppOriginalLaunchOptions("7", "old")
    const first = timedOut
      ? assert.rejects(old.flush(), /timed out/)
      : old.flush()
    await flush()
    if (timedOut) {
      t.mock.timers.tick(5000)
      await first
    }
    old.dispose()
    const replacement = await bundle("new")
    const opening = await replacement.load()
    assert.equal(opening.profiles[7], undefined)
    assert.equal(replacement.isWritePending(), true)
    assert.deepEqual(calls, ["old"])
    await assert.rejects(
      replacement.update(() => {}),
      /pending/,
    )
    gate.resolve()
    await first
    await flush()
    await replacement.whenWriteSettled()
    const loaded = await replacement.load()
    assert.equal(loaded.profiles[7].originalLaunchOptions, "old")
    replacement.actions.setAppOverrideCommand("7", "new")
    await replacement.flush()
    assert.equal(file.profiles[7].originalLaunchOptions, "old")
    assert.equal(file.profiles[7].overrideCommand, "new")
    assert.deepEqual(calls, ["old", "new"])
  })
}

function sharedFile(original, disabled = false) {
  const gate = Promise.withResolvers()
  const fence = {}
  let file = {
    profiles: {
      1: {
        state: {},
        originalLaunchOptions: original,
        disableAutoManageLaunchOptions: disabled,
      },
    },
  }
  function service() {
    return createSettingsService(
      {
        loadSettings: async () => structuredClone(file),
        saveSettings: async (data) => {
          await gate.promise
          file = structuredClone(data)
        },
        saveBackup: async () => {},
      },
      undefined,
      { fence },
    )
  }
  return {
    service,
    gate,
    replaceOriginal(value) {
      file.profiles[1].originalLaunchOptions = value
    },
    original: () => file.profiles[1].originalLaunchOptions,
  }
}

test("Inactive waits for Decky startup readiness and this game's delayed Steam confirmation", async (t) => {
  current = "--old"
  const shell = Promise.withResolvers()
  let release
  const plugin = mount({
    shortcut: false,
    preferences: {
      state: { ...automatic().state, launchOptionSort: "global-active" },
      subscribe: () => () => {},
    },
    service: sharedFile(current).service(),
    shellReady: shell.promise,
    deferDetails(callback) {
      if (listeners.size === 2) release = callback
      else queueMicrotask(callback)
    },
  })
  await flush()
  const services = plugin.content[1].services
  const { api, actor } = startMachine(
    t,
    appLaunchOptionsMachine,
    connectAppLaunchOptions,
    {
      ...services,
      appId: "1",
    },
  )
  await flush()
  assert.equal(api().snapshot.status, "unmanaged")
  assert.equal(api().showInactiveAutoManageWarning, false)
  assert.equal(plugin.sync.isAutomaticApplyPending("2"), false)
  shell.resolve(true)
  await flush()
  assert.equal(typeof release, "function")
  assert.equal(api().showInactiveAutoManageWarning, false)
  assert.deepEqual(writes, [])
  release()
  await flush()
  assert.equal(current, info.COMMAND)
  assert.equal(api().snapshot.status, "managed")
  assert.equal(api().showInactiveAutoManageWarning, false)
  assert.equal(plugin.sync.isAutomaticApplyPending("1"), false)
  actor.stop()
  plugin.onDismount()
})

function visitLibraryPage(plugin, appid) {
  let cleanup
  const modules = {
    react: { useEffect: (effect) => (cleanup = effect()) },
    "@decky/ui": { useParams: () => ({ appid }) },
  }
  const page = {}
  const source = compile(
    new URL("../src/components/apply-launch-options.tsx", import.meta.url),
  )
  vm.runInNewContext(`(function(exports, require){${source}\n})`, {
    console,
  })(page, (name) => modules[name])
  page.ApplyLaunchOptions({ services: plugin.content[1].services })
  return cleanup
}

async function optedOutGame(t, { field = "", original, enabled = true } = {}) {
  current = field
  const file = sharedFile(original, true)
  const plugin = mount({
    shortcut: false,
    preferences: {
      state: {
        autoManageByScope: { steam: enabled },
        launchOptionSort: "global-active",
      },
      subscribe: () => () => {},
    },
    service: file.service(),
  })
  await flush()
  let leave = visitLibraryPage(plugin, "1")
  await flush()
  const { api } = startMachine(
    t,
    appLaunchOptionsMachine,
    connectAppLaunchOptions,
    {
      ...plugin.content[1].services,
      appId: "1",
    },
  )
  t.after(async () => {
    leave()
    heldWrites = undefined
    plugin.onDismount()
    await window.dloLaunchOptionsRestored
  })
  await flush()
  const advanced = appPage("1", { api })
  const toggle = () =>
    advanced().find(
      (row) =>
        row.type === "toggle" &&
        row.label === 'Disable "Auto-manage Launch Options" for this app',
    )
  assert.equal(toggle().checked, true)
  assert.equal(toggle().disabled, false)
  assert.equal(api().showInactiveAutoManageWarning, true)
  assert.deepEqual(writes, [])
  async function revisit() {
    leave()
    leave = visitLibraryPage(plugin, "1")
    await flush()
  }
  return { api, toggle, file, plugin, revisit }
}

for (const [name, field, original] of [
  ["no saved Original", "", undefined],
  ["an empty Original", "", ""],
  ["a saved Original", "", "--saved"],
  ["a custom Steam command", "  LANG=C %command% --old  ", ""],
]) {
  test(
    "Advanced immediately resumes automatic management with " + name,
    async (t) => {
      const { api, toggle, file, plugin } = await optedOutGame(t, {
        field,
        original,
      })
      const backups = []
      plugin.settingsService.saveBackup = async (_, command) =>
        backups.push(command)
      heldWrites = []
      toggle().onChange(false)
      await flush()
      assert.equal(
        plugin.settingsService.persisted().profiles[1]
          .disableAutoManageLaunchOptions,
        true,
      )
      assert.deepEqual(writes, [])
      assert.equal(plugin.sync.isAutomaticApplyPending("1"), true)
      assert.equal(api().showInactiveAutoManageWarning, false)
      file.gate.resolve()
      await flush()
      assert.equal(toggle().checked, false)
      assert.deepEqual(writes, [{ appid: 1, value: info.COMMAND }])
      assert.deepEqual(backups, field ? [field] : [])
      assert.equal(file.original() ?? "", field || original || "")
      assert.equal(plugin.sync.isAutomaticApplyPending("1"), true)
      assert.equal(api().showInactiveAutoManageWarning, false)
      const [publish] = heldWrites
      heldWrites = undefined
      publish()
      await flush()
      assert.equal(current, info.COMMAND)
      assert.equal(api().snapshot.status, "managed")
      assert.equal(plugin.sync.isAutomaticApplyPending("1"), false)
      assert.equal(writes.length, 1)
    },
  )
}

test("Advanced opt-in preserves Original on a revisit after Steam loses the launcher", async (t) => {
  const { toggle, file, revisit } = await optedOutGame(t, {
    original: "--saved",
  })
  file.gate.resolve()
  toggle().onChange(false)
  await flush()
  assert.equal(current, info.COMMAND)
  await revisit()
  assert.equal(writes.length, 1)
  current = ""
  await revisit()
  assert.equal(writes.length, 2)
  assert.equal(current, info.COMMAND)
  assert.equal(file.original(), "--saved")
})

test("Advanced saves the opt-in without applying when the Steam scope is off", async (t) => {
  const { api, toggle, file, plugin } = await optedOutGame(t, {
    enabled: false,
    original: "--saved",
  })
  file.gate.resolve()
  toggle().onChange(false)
  await flush()
  assert.equal(toggle().checked, false)
  assert.equal(
    plugin.settingsService.persisted().profiles[1]
      .disableAutoManageLaunchOptions,
    undefined,
  )
  assert.equal(file.original(), "--saved")
  assert.equal(api().showInactiveAutoManageWarning, true)
  assert.deepEqual(writes, [])
})

test("Advanced never applies a rejected opt-in", async (t) => {
  const { toggle, file, plugin } = await optedOutGame(t, {
    original: "--saved",
  })
  toggle().onChange(false)
  await flush()
  const saving = plugin.settingsService.flush()
  file.gate.reject(new Error("Settings refused"))
  await assert.rejects(saving, /Settings refused/)
  await flush()
  assert.equal(toggle().checked, true)
  assert.equal(file.original(), "--saved")
  assert.equal(plugin.sync.isAutomaticApplyPending("1"), false)
  assert.deepEqual(writes, [])
})

test("Advanced cancels a pending opt-in when the app is disabled again", async (t) => {
  const { toggle, file, plugin } = await optedOutGame(t, {
    original: "--saved",
  })
  const ready = Promise.withResolvers()
  plugin.storeAdapter.isLauncherReady = () => ready.promise
  file.gate.resolve()
  toggle().onChange(false)
  await flush()
  assert.equal(plugin.sync.isAutomaticApplyPending("1"), true)
  assert.equal(toggle().disabled, false)
  toggle().onChange(true)
  await flush()
  ready.resolve(true)
  await flush()
  assert.equal(toggle().checked, true)
  assert.equal(file.original(), "--saved")
  assert.equal(plugin.sync.isAutomaticApplyPending("1"), false)
  assert.deepEqual(writes, [])
})

test("A Steam Properties edit survives plugin reload, Portal's next library visit and Revert", async () => {
  const old = "DLO_QA_ORIG=old %command%"
  const replacement = 'DLO_QA_ORIG="new value" %command%'
  current = old
  let file = {
    profiles: {},
    launchOptions: [{ id: "skip", name: "Skip intro", on: "%command% -novid" }],
  }
  const platform = {
    loadSettings: async () => structuredClone(file),
    saveSettings: async (data) => {
      file = structuredClone(data)
    },
    saveBackup: async () => {},
  }
  const preferences = { state: { autoManageByScope: { steam: true } } }
  const start = () =>
    mount({
      shortcut: false,
      preferences,
      service: createSettingsService(platform),
    })
  const first = start()
  const leave = visitLibraryPage(first, portal)
  await flush()
  assert.equal(current, info.COMMAND)
  assert.equal(file.profiles[portal].originalLaunchOptions, old)
  first.settingsService.actions.setAppLaunchOptionState(portal, "skip", true)
  await first.settingsService.flush()
  leave()

  // The player replaces the whole launcher in Steam, outside DLO.
  current = replacement
  first.onDismount()
  await restoredWithinTurn()
  const next = start()
  await flush()
  const install = { appid: Number(portal), value: info.COMMAND }
  assert.deepEqual(writes, [install])
  assert.equal(current, replacement)
  assert.equal(file.profiles[portal].originalLaunchOptions, old)

  const close = visitLibraryPage(next, portal)
  await flush()
  close()
  assert.deepEqual(writes, [install, install])
  assert.equal(current, info.COMMAND)
  assert.equal(file.profiles[portal].originalLaunchOptions, replacement)
  assert.deepEqual(resolveGame(file, portal), [
    ["/fixture/game", "-novid"],
    { DLO_QA_ORIG: "new value" },
  ])
  preferences.state.autoManageByScope.steam = false
  await next.sync.revertToOriginal(await snapshot(next, portal))
  assert.equal(current, replacement)
  next.onDismount()
  await restoredWithinTurn()
  assert.deepEqual(writes, [
    install,
    install,
    { appid: Number(portal), value: replacement },
  ])
})

for (const delay of ["metadata", "readiness"]) {
  test(`a cold page preserves Original edited before startup ${delay} resolves`, async () => {
    current = ""
    const gate = Promise.withResolvers()
    const opening = Promise.withResolvers()
    let file = { profiles: {} }
    const saves = []
    const service = createSettingsService({
      async loadSettings() {
        await opening.promise
        return structuredClone(file)
      },
      async saveSettings(data) {
        file = structuredClone(data)
        saves.push(file.profiles[1].originalLaunchOptions)
      },
      saveBackup: () => assert.fail("stale capture"),
    })
    const plugin = mount({
      service,
      preferences: enabled(),
      infoReady: delay === "metadata" ? gate.promise : Promise.resolve(info),
      shellReady: delay === "readiness" ? gate.promise : Promise.resolve(true),
    })
    const cleanup = visitLibraryPage(plugin, "1")
    await flush()
    assert.equal(service.persisted(), undefined)
    opening.resolve()
    await flush()
    if (delay === "readiness") cleanup()
    service.actions.setAppOriginalLaunchOptions("1", "--typed")
    await service.flush()
    gate.resolve(delay === "metadata" ? info : true)
    await flush()
    assert.deepEqual(saves, ["--typed"])
    assert.equal(file.profiles[1].originalLaunchOptions, "--typed")
    assert.deepEqual(writes, [])
    assert.equal(current, "")
    if (delay === "metadata") cleanup()
    plugin.onDismount()
    await restoredWithinTurn()
  })
}

for (const outcome of [
  "success",
  "rejection",
  "edited",
  "replacement",
  "unpublished",
]) {
  test(`a timed-out owner restores only unchanged originals on dismount (${outcome})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const file = sharedFile("--verified")
    const service = file.service()
    const plugin = mount({ service })
    await flush()
    service.actions.setAppOriginalLaunchOptions(
      outcome === "edited" ? "1" : "7",
      "--pending",
    )
    const timedOut = assert.rejects(service.flush(), /timed out/)
    await flush()
    if (outcome === "unpublished") {
      file.replaceOriginal("--external")
      const visible = await service.load()
      assert.equal(visible.profiles[1].originalLaunchOptions, "--verified")
      file.replaceOriginal("--verified")
    }
    t.mock.timers.tick(5000)
    await timedOut
    assert.equal(service.isWritePending(), true)
    if (outcome === "replacement") {
      file.replaceOriginal("--external")
      await service.load()
      file.replaceOriginal("--verified")
      await service.load()
    }
    plugin.onDismount()
    const handoff = await restoredWithinTurn()
    const safe = outcome === "success" || outcome === "rejection"
    assert.equal(current, safe ? "--verified" : info.COMMAND)
    assert.equal(
      handoff[1]?.originalLaunchOptions,
      safe ? "--verified" : undefined,
    )
    assert.equal(writes.length, safe ? 1 : 0)
    if (outcome === "rejection") file.gate.reject(new Error("rejected"))
    else file.gate.resolve()
    await flush()
    assert.equal(writes.length, safe ? 1 : 0)
  })
}

for (const mode of ["same owner", "new owner", "changed original"]) {
  test(`dismount during a compensating save requires the original owner's evidence (${mode})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const first = Promise.withResolvers()
    const repair = Promise.withResolvers()
    const fence = {}
    let file = {
      profiles: { 1: { state: {}, originalLaunchOptions: "--verified" } },
    }
    let saves = 0
    const open = () =>
      createSettingsService(
        {
          loadSettings: async () => structuredClone(file),
          async saveSettings(data) {
            await (++saves === 1 ? first : repair).promise
            file = structuredClone(data)
          },
        },
        undefined,
        { fence },
      )
    const service = open()
    await service.load()
    service.actions.setAppOriginalLaunchOptions("7", "--pending")
    const timedOut = assert.rejects(service.flush(), /timed out/)
    await flush()
    t.mock.timers.tick(5000)
    await timedOut
    file.profiles[2] = { state: {}, originalLaunchOptions: "--external" }
    if (mode === "changed original")
      file.profiles[1].originalLaunchOptions = "--changed"
    await service.load()
    if (mode === "new owner") service.dispose()
    const owner = mode === "new owner" ? open() : service
    const plugin = mount({ service: owner })
    await owner.load()
    first.resolve()
    await flush()
    assert.equal(saves, 2)
    assert.equal(owner.isWritePending(), true)
    assert.equal(
      owner.inFlightSettings().profiles[2].originalLaunchOptions,
      "--external",
    )
    plugin.onDismount()
    const handoff = await restoredWithinTurn()
    assert.deepEqual(Object.keys(handoff), mode === "same owner" ? ["1"] : [])
    assert.equal(current, mode === "same owner" ? "--verified" : info.COMMAND)
    repair.resolve()
    await flush()
  })
}

for (const edit of ["", "--typed"]) {
  test(`explicit Apply resolves a reload conflict without recapturing the old field (Original = ${edit})`, async () => {
    current = "mangohud " + info.COMMAND
    const file = sharedFile("--old")
    file.gate.resolve()
    const first = mount({ service: file.service() })
    await flush()
    first.onDismount()
    await restoredWithinTurn()
    assert.equal(current, "--old")
    let delayed
    const plugin = mount({
      service: file.service(),
      preferences: enabled(),
      deferDetails(callback) {
        if (!delayed) delayed = callback
        else queueMicrotask(callback)
      },
    })
    await flush()
    const shown = await snapshot(plugin)
    plugin.settingsService.actions.setAppOriginalLaunchOptions("1", edit)
    await plugin.settingsService.flush()
    delayed()
    await flush()
    await plugin.sync.autoApplyIfEligible("1")
    assert.equal(current, "--old")
    current = "--external"
    await assert.rejects(plugin.sync.applyManagedCommand(shown), /changed/)
    assert.equal(current, "--external")
    current = "--old"
    await plugin.sync.applyManagedCommand(await snapshot(plugin))
    assert.equal(current, info.COMMAND)
    assert.equal(file.original(), edit)
    plugin.onDismount()
    const handoff = await restoredWithinTurn()
    assert.equal(handoff[1].originalLaunchOptions, edit)
    assert.equal(current, edit)
    mount({ service: file.service() })
    await flush()
    assert.equal(current, info.COMMAND)
    assert.equal(file.original(), edit)
  })
}

for (const manual of [true, false]) {
  for (const change of ["before unload", "profile", "scope"]) {
    test(`an opted-out recovery retains Original for ${manual ? "manual" : "automatic"} Apply (${change})`, async () => {
      const wrapper = "mangohud " + info.COMMAND
      current = wrapper
      const file = sharedFile("--old")
      file.gate.resolve()
      const first = mount({
        service: file.service(),
        preferences: enabled(),
        shellReady: Promise.resolve(false),
      })
      await flush()
      await first.sync.autoApplyIfEligible("1")
      first.settingsService.actions.setAppOriginalLaunchOptions("1", "--typed")
      if (change === "before unload")
        first.settingsService.actions.setAppDisableAutoManageLaunchOptions(
          "1",
          true,
        )
      await first.settingsService.flush()
      first.onDismount()
      const restored = await restoredWithinTurn()
      assert.equal(restored[1].automaticRecovery, true)
      let deliver
      const preferences = enabled()
      const next = mount({
        service: file.service(),
        preferences,
        deferDetails(callback) {
          if (!deliver) deliver = callback
          else queueMicrotask(callback)
        },
      })
      await flush()
      if (change === "profile") {
        next.settingsService.actions.setAppDisableAutoManageLaunchOptions(
          "1",
          true,
        )
        await next.settingsService.flush()
      }
      if (change === "scope")
        preferences.state.autoManageByScope["steam-non-steam"] = false
      deliver()
      await flush()
      await next.sync.autoApplyIfEligible("1")
      assert.deepEqual(
        writes.map(({ value }) => value),
        ["--old"],
      )
      const backups = []
      next.settingsService.saveBackup = async (_, command) =>
        backups.push(command)
      if (manual) await next.sync.applyManagedCommand(await snapshot(next))
      else {
        preferences.state.autoManageByScope["steam-non-steam"] = true
        next.settingsService.actions.setAppDisableAutoManageLaunchOptions(
          "1",
          false,
        )
        await next.settingsService.flush()
        await next.sync.autoApplyIfEligible("1")
      }
      assert.equal(current, manual ? info.COMMAND : wrapper)
      assert.equal(file.original(), "--typed")
      assert.deepEqual(backups, [])
      next.settingsService.dispose()
    })
  }
}

for (const edit of [false, true]) {
  test(`unload during a missing-launcher setter preserves its handoff (edit=${edit})`, async () => {
    const wrapper = "mangohud " + info.COMMAND
    current = wrapper
    const file = sharedFile("--old")
    file.gate.resolve()
    const first = mount({
      service: file.service(),
      preferences: enabled(),
      shellReady: Promise.resolve(false),
    })
    await flush()
    heldWrites = []
    const recovering = first.sync.autoApplyIfEligible("1")
    await flush()
    assert.equal(heldWrites.length, 1)
    if (edit) {
      first.settingsService.actions.setAppOriginalLaunchOptions("1", "--typed")
      await first.settingsService.flush()
    }
    first.onDismount()
    const [publish] = heldWrites
    heldWrites = undefined
    publish()
    await recovering
    const handoff = await restoredWithinTurn()
    assert.equal(handoff[1].managedLaunchOptions, wrapper)
    assert.equal(handoff[1].automaticRecovery, true)
    const next = mount({ service: file.service(), preferences: enabled() })
    await flush()
    await next.sync.autoApplyIfEligible("1")
    assert.equal(current, wrapper)
    assert.equal(file.original(), edit ? "--typed" : "--old")
    next.settingsService.dispose()
  })
}

for (const change of ["issued opt-out", "profile", "scope"]) {
  test(`missing-launcher recovery honors a late ${change} on reload`, async () => {
    current = "mangohud " + info.COMMAND
    const file = sharedFile("--old")
    const first = mount({
      service: file.service(),
      preferences: enabled(),
      shellReady: Promise.resolve(false),
    })
    await flush()
    await first.sync.autoApplyIfEligible("1")
    assert.equal(current, "--old")
    if (change === "issued opt-out") {
      first.settingsService.actions.setAppDisableAutoManageLaunchOptions(
        "1",
        true,
      )
      await flush()
    }
    first.onDismount()
    const handoff = await restoredWithinTurn()
    assert.equal(handoff[1].automaticRecovery, true)
    file.gate.resolve()
    await first.settingsService.flush()
    const preferences = enabled()
    let deliver
    const next = mount({
      service: file.service(),
      preferences,
      deferDetails: (callback) => (deliver = callback),
    })
    await flush()
    if (change === "profile") {
      next.settingsService.actions.setAppDisableAutoManageLaunchOptions(
        "1",
        true,
      )
      await next.settingsService.flush()
    }
    if (change === "scope")
      preferences.state.autoManageByScope["steam-non-steam"] = false
    deliver()
    await flush()
    assert.equal(current, "--old")
    assert.deepEqual(
      writes.map(({ value }) => value),
      ["--old"],
    )
    next.settingsService.dispose()
  })
}

for (const timing of [
  "before mount",
  "after mount",
  "late",
  "rejected",
  "opted out",
  "external",
  "queued draft",
]) {
  test(`an issued original survives reload with its wrapper (${timing})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const wrapper = "gamescope -f -- " + info.COMMAND
    current = wrapper
    const original = timing === "late" ? "" : "--saved"
    const file = sharedFile(original, timing === "opted out")
    const first = mount({ service: file.service(), preferences: enabled() })
    await flush()
    first.settingsService.actions.setAppOriginalLaunchOptions("1", "--typed")
    const saving = first.settingsService.flush().catch((e) => e.message)
    await flush()
    if (timing === "queued draft") {
      first.settingsService.actions.setAppOriginalLaunchOptions(
        "1",
        "--not-issued",
      )
      void first.settingsService.flush().catch(() => {})
    }
    first.onDismount()
    const handoff = await restoredWithinTurn()
    assert.equal(current, original)
    assert.equal(handoff[1].pendingOriginalLaunchOptions, "--typed")
    if (timing === "before mount") {
      file.gate.resolve()
      await saving
    }
    const next = mount({ service: file.service(), preferences: enabled() })
    await flush()
    const visit =
      timing === "after mount" ? next.sync.autoApplyIfEligible("1") : undefined
    if (timing === "late") {
      t.mock.timers.tick(5100)
      await flush()
      assert.equal(current, original)
      await next.sync.autoApplyIfEligible("1")
      assert.equal(writes.length, 1)
    }
    if (timing === "external") current = "--external"
    if (timing === "rejected") file.gate.reject(new Error("rejected"))
    else file.gate.resolve()
    await saving
    await visit
    await flush()
    if (timing !== "external") await next.sync.autoApplyIfEligible("1")
    assert.equal(file.original(), timing === "rejected" ? original : "--typed")
    assert.equal(current, timing === "external" ? "--external" : wrapper)
    assert.deepEqual(
      writes.map((x) => x.value),
      timing === "external" ? [original] : [original, wrapper],
    )
    next.settingsService.dispose()
  })
}

for (const reject of [true, false]) {
  test(`late unrelated save resumes a closed manual game once (reject=${reject})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const file = sharedFile("--old")
    const first = mount({ service: file.service() })
    await flush()
    first.settingsService.actions.setAppOriginalLaunchOptions("2", "--other")
    const saving = first.settingsService.flush().catch(() => {})
    await flush()
    first.onDismount()
    await restoredWithinTurn()
    const interrupted = mount({ service: file.service() })
    await flush()
    t.mock.timers.tick(5100)
    await flush()
    assert.equal(interrupted.settingsService.isWritePending(), true)
    current = info.COMMAND
    interrupted.onDismount()
    await restoredWithinTurn()
    assert.equal(
      writes.length,
      1,
      "provisional settings cannot authorize dismount",
    )
    current = "--old"
    const last = mount({ service: file.service() })
    await flush()
    t.mock.timers.tick(5100)
    await flush()
    if (reject) file.gate.reject(new Error("rejected"))
    else file.gate.resolve()
    await saving
    await flush()
    assert.deepEqual(
      writes.map((x) => x.value),
      ["--old", info.COMMAND],
    )
    last.settingsService.dispose()
  })
}

test("a missing launcher and reload preserve a confirmed concurrent edit", async () => {
  current = "mangohud " + info.COMMAND
  const wrapper = current
  const file = sharedFile("--old")
  const first = mount({
    service: file.service(),
    preferences: enabled(),
    shellReady: Promise.resolve(false),
  })
  await flush()
  first.settingsService.actions.setAppOriginalLaunchOptions("1", "--typed")
  await flush()
  await first.sync.autoApplyIfEligible("1")
  assert.equal(current, "--old")
  file.gate.resolve()
  await first.settingsService.flush()
  first.onDismount()
  await restoredWithinTurn()
  const next = mount({ service: file.service(), preferences: enabled() })
  await flush()
  await next.sync.autoApplyIfEligible("1")
  assert.equal(current, wrapper)
  assert.equal(file.original(), "--typed")
  next.settingsService.dispose()
})

test("an unrelated replacement original cannot be consumed by an early page visit", async () => {
  manualHandoff()
  const replacement = {
    profiles: { 1: { state: {}, originalLaunchOptions: "--external" } },
  }
  const next = mount({
    settingsReady: Promise.resolve(replacement),
    preferences: enabled(),
  })
  await next.sync.autoApplyIfEligible("1")
  await flush()
  assert.equal(
    next.settingsService.persisted().profiles[1].originalLaunchOptions,
    "--external",
  )
  assert.deepEqual(writes, [])
})
