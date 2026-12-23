import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { setImmediate as settle } from "node:timers/promises"
import ts from "typescript"
import * as shared from "../src/core/shared.ts"
import * as utils from "../src/core/utils/index.ts"
import * as profileActions from "../src/core/settings/profile-actions.ts"
import { setup } from "./core-fixture.mjs"

const source = ts.transpileModule(
  readFileSync(
    new URL("../src/app-launch-options-api.ts", import.meta.url),
    "utf8",
  ),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText

// The real API, services and reducers share one cache. Only the event target,
// live Steam field and platform RPCs are in memory.
async function start(t) {
  const { platform, store, settings, preferences, sync } = setup(t)
  platform.data = { launchOptions: [shared.launchOptionFactory({ id: "one" })] }
  await settings.load()
  store.toProfileKey = (id) => id
  store.subscribeApp = (id, notify) => {
    notify({ ...store.snapshot(), appId: id, profileKey: id })
    return () => {}
  }
  const modules = {
    "./core/shared": shared,
    "./core/utils": utils,
    "./core/settings/profile-actions": profileActions,
    "./stores": { settingsService: settings, launchOptionsSyncService: sync },
    "./adapters/decky": {
      launchOptionsLifecycle: { active: true },
      readAppLaunchOptions: async () => store.command,
      appLaunchOptionsIncludesSupportedDloCommand: (command) =>
        command === "launcher",
      storeAdapter: store,
      platformAdapter: { getInfo: async () => ({}) },
    },
  }
  const window = new EventTarget()
  const exports = {}
  new Function("exports", "require", "window", source)(
    exports,
    (name) => modules[name],
    window,
  )
  t.after(exports.registerAppLaunchOptionsApi())
  const request = (type, detail = {}) =>
    new Promise((onResult) =>
      window.dispatchEvent(
        new CustomEvent(type, { detail: { ...detail, onResult } }),
      ),
    )
  return {
    platform,
    store,
    settings,
    preferences,
    set: () =>
      request(shared.setAppLaunchOptionsEventType, {
        appid: 1,
        state: { one: true },
      }),
    get: (appid) => request(shared.getAppLaunchOptionsEventType, { appid }),
    getAll: () => request(shared.getLaunchOptionsEventType),
  }
}

test("a hung auto-apply refresh releases the API queues and reports the saved selection", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { platform, settings, set, get, getAll } = await start(t)
  const gate = Promise.withResolvers()
  const save = platform.saveSettings.bind(platform)
  const read = platform.loadSettings.bind(platform)
  platform.saveSettings = async (data) => {
    await save(data)
    platform.loadSettings = () => {
      platform.loadSettings = read
      return gate.promise
    }
  }
  const result = set()
  await settle()
  const same = get(1)
  const other = get(2)
  const all = getAll()
  await settle()
  t.mock.timers.tick(5000)
  const failed = await result
  assert.equal(failed.ok, false)
  assert.equal(failed.settingsSaved, true)
  assert.equal(failed.managed, null)
  assert.equal(failed.launchOptions[0].id, "one")
  assert.match(failed.error, /timed out/)
  for (const response of await Promise.all([other, all])) {
    assert.equal(response.ok, false)
    assert.match(response.error, /timed out/)
  }
  assert.equal((await same).launchOptions[0].id, "one")
  gate.resolve(null)
  await settle()
  assert.deepEqual(settings.persisted(), platform.data)
})

test("Set reports partial success when the file changed before fsync failed", async (t) => {
  const { platform, settings, store, set } = await start(t)
  const save = platform.saveSettings.bind(platform)
  platform.saveSettings = async (data) => {
    await save(data)
    throw Error("fsync failed")
  }
  const result = await set()
  assert.equal(result.ok, false)
  assert.match(result.error, /fsync failed/)
  assert.equal(result.settingsSaved, true)
  assert.equal(result.managed, null)
  assert.equal(result.launchOptions[0].id, "one")
  assert.deepEqual(settings.persisted(), platform.data)
  assert.equal(store.command, "--custom")
})

test("Get observes the command after a delayed settings read", async (t) => {
  const { platform, store, get } = await start(t)
  const gate = Promise.withResolvers()
  platform.loadSettings = () => gate.promise
  const result = get(1)
  await settle()
  store.command = "launcher"
  gate.resolve(platform.data)
  assert.equal((await result).managed, true)
})

for (const optOut of ["scope", "profile"]) {
  for (const command of ["launcher", undefined]) {
    test(`Set rechecks ${command ?? "missing data"} after a ${optOut} opt-out during readiness`, async (t) => {
      const { store, preferences, settings, set } = await start(t)
      const gate = Promise.withResolvers()
      store.isLauncherReady = () => gate.promise
      const setting = set()
      await settle()
      if (optOut === "scope") {
        preferences.setState((p) => {
          p.autoManageByScope.games = false
        })
      } else {
        settings.actions.setAppDisableAutoManageLaunchOptions("1", true)
        await settings.flush()
      }
      store.command = command
      gate.resolve(true)
      const result = await setting
      assert.equal(result.ok, command !== undefined)
      if (command === undefined) assert.equal(result.settingsSaved, true)
      assert.equal(result.managed, command === undefined ? null : true)
      assert.equal(result.launchOptions[0].id, "one")
      assert.equal(store.command, command)
    })
  }

  test(`Set reports a Steam edit while saving with ${optOut} auto-management disabled`, async (t) => {
    const { platform, store, preferences, set, get } = await start(t)
    if (optOut === "scope") {
      preferences.setState((p) => {
        p.autoManageByScope.games = false
      })
    } else {
      platform.data.profiles = {
        1: { state: {}, disableAutoManageLaunchOptions: true },
      }
    }
    const save = platform.saveSettings.bind(platform)
    platform.saveSettings = async (data) => {
      await save(data)
      store.command = "launcher"
    }
    const result = await set()
    assert.equal(result.ok, true)
    assert.equal(result.managed, true)
    assert.equal((await get(1)).managed, result.managed)
  })
}
