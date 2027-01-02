import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { setImmediate as settle } from "node:timers/promises"
import ts from "typescript"
import * as shared from "launch-options-core/shared"
import * as utils from "launch-options-core/utils"
import * as profileActions from "launch-options-core/settings/profile-actions"
import { setup } from "launch-options-core/testing/core"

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
  store.writeAppCommand = async (_, command) => {
    store.command = command
  }
  store.subscribeApp = (id, notify) => {
    notify({ ...store.snapshot(), appId: id, profileKey: id })
    return () => {}
  }
  const modules = {
    "launch-options-core/shared": shared,
    "launch-options-core/utils": utils,
    "launch-options-core/settings/profile-actions": profileActions,
    "./adapters/decky": {
      platformAdapter: { getInfo: async () => ({}) },
      readAppLaunchOptions: async () => store.command,
      appLaunchOptionsIncludesSupportedDloCommand: (command) =>
        command === "launcher",
    },
  }
  const window = new EventTarget()
  const exports = {}
  new Function("exports", "require", "window", source)(
    exports,
    (name) => modules[name],
    window,
  )
  t.after(
    exports.registerAppLaunchOptionsApi({
      settings,
      sync,
      store,
      platform: modules["./adapters/decky"].platformAdapter,
      lifecycle: { active: true },
    }),
  )
  const request = (type, detail = {}) =>
    new Promise((onResult) =>
      window.dispatchEvent(
        new CustomEvent(type, { detail: { ...detail, onResult } }),
      ),
    )
  return {
    window,
    request,
    adapters: modules["./adapters/decky"],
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

test("hidden controls cannot be listed or activated through plugin events", async (t) => {
  const { platform, get, getAll, set } = await start(t)
  platform.data.hiddenLaunchOptions = ["option:one"]
  platform.data.launchOptions[0].enableGlobally = true
  assert.deepEqual((await getAll()).launchOptions, [])
  assert.deepEqual((await get(1)).launchOptions, [])
  assert.deepEqual(await set(), {
    ok: false,
    error: "unknown launch option ids: one",
  })
  assert.equal(platform.data.profiles, undefined)
})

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

test("Set reports a confirmed save after a temporary verification outage", async (t) => {
  const { platform, settings, store, set, getAll } = await start(t)
  const gate = Promise.withResolvers()
  const save = platform.saveSettings.bind(platform)
  const read = platform.loadSettings.bind(platform)
  let failures = 0
  platform.loadSettings = async () => {
    if (failures > 0) {
      failures--
      throw new Error("temporarily unavailable")
    }
    return read()
  }
  platform.saveSettings = async (data) => {
    await gate.promise
    await save(data)
    failures = 2
  }
  const setting = set()
  await settle()
  await getAll()
  gate.resolve()
  const result = await setting
  assert.equal(failures, 0)
  assert.equal(settings.isWritePending(), false)
  assert.equal(result.ok, false)
  assert.equal(result.settingsSaved, true)
  assert.equal(result.managed, null)
  assert.equal(result.launchOptions[0].id, "one")
  assert.doesNotMatch(result.error, /unconfirmed/)
  assert.equal(store.command, "--custom")
})

for (const outcome of ["saved", "replaced", "durability failure"]) {
  test(`Set waits for the final outcome of a provisional file match (${outcome})`, async (t) => {
    const replacement = outcome === "replaced"
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const { platform, settings, store, set, getAll } = await start(t)
    const write = Promise.withResolvers()
    const reply = Promise.withResolvers()
    const save = platform.saveSettings.bind(platform)
    platform.saveSettings = async (data) => {
      await write.promise
      await save(data)
      await reply.promise
    }
    let responses = 0
    const setting = set().then((result) => {
      responses++
      return result
    })
    await settle()
    if (replacement)
      platform.data = {
        launchOptions: [shared.launchOptionFactory({ id: "two" })],
      }
    await getAll()
    write.resolve()
    await settle()
    t.mock.timers.tick(5000)
    await settle()
    assert.equal(platform.data.profiles[1].state.one, true)
    assert.equal(responses, 0)
    if (outcome === "durability failure")
      reply.reject(new Error("fsync failed"))
    else reply.resolve()
    const result = await setting
    assert.equal(result.ok, false)
    assert.equal(!!result.settingsSaved, !replacement)
    assert.equal(settings.isWritePending(), false)
    assert.equal(platform.data.launchOptions[0].id, replacement ? "two" : "one")
    if (replacement) {
      assert.equal(result.launchOptions, undefined)
      assert.match(result.error, /did not survive recovery/)
    } else {
      assert.equal(result.managed, null)
      assert.equal(result.launchOptions[0].id, "one")
      assert.match(result.error, /Steam launch options were not verified/)
      if (outcome === "durability failure")
        assert.match(
          result.error,
          /durability could not be confirmed: fsync failed/,
        )
    }
    assert.equal(store.command, "--custom")
    assert.equal(responses, 1)
  })
}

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

test("Get includes a selection confirmed before the Steam response", async (t) => {
  const { settings, adapters, get } = await start(t)
  const gate = Promise.withResolvers()
  adapters.readAppLaunchOptions = () => gate.promise
  const result = get(1)
  await settle()
  settings.actions.setAppLaunchOptionState("1", "one", true)
  await settings.flush()
  gate.resolve("launcher")
  const reply = await result
  assert.equal(reply.managed, true)
  assert.deepEqual(
    reply.launchOptions.map((item) => item.id),
    ["one"],
  )
})

test("Set reports the latest confirmed selection after a delayed Steam reply", async (t) => {
  const { settings, platform, store, set, get } = await start(t)
  platform.data.launchOptions.push(shared.launchOptionFactory({ id: "two" }))
  store.command = "launcher"
  const subscribe = store.subscribeApp
  const delayed = Promise.withResolvers()
  store.subscribeApp = (id, notify) => {
    store.subscribeApp = subscribe
    delayed.promise.then(() => subscribe(id, notify))
    return () => {}
  }
  const setting = set()
  const reading = get(1)
  await settle()
  assert.equal(platform.data.profiles[1].state.one, true)
  settings.actions.setAppLaunchOptionState("1", "one", false)
  settings.actions.setAppLaunchOptionState("1", "two", true)
  await settings.flush()
  delayed.resolve()
  const result = await setting
  assert.equal(result.ok, true)
  assert.deepEqual(
    result.launchOptions.map((item) => item.id),
    ["two"],
  )
  assert.deepEqual(await reading, result)
})

for (const pending of [true, false]) {
  test(`a partial Set failure reports only confirmed changes (UI edit pending=${pending})`, async (t) => {
    const { store, settings, platform, set } = await start(t)
    const check = Promise.withResolvers()
    const edit = Promise.withResolvers()
    store.isLauncherReady = () => check.promise
    const setting = set()
    await settle()
    assert.equal(platform.data.profiles[1].state.one, true)
    const save = platform.saveSettings.bind(platform)
    platform.saveSettings = async (data) => {
      await edit.promise
      await save(data)
    }
    settings.actions.setAppLaunchOptionState("1", "one", false)
    if (!pending) {
      edit.resolve()
      await settings.flush()
    }
    check.reject(Error("offline"))
    const result = await setting
    assert.equal(result.ok, false)
    assert.equal(result.settingsSaved, true)
    assert.equal(result.managed, null)
    assert.deepEqual(
      result.launchOptions.map((item) => item.id),
      pending ? ["one"] : [],
    )
    edit.resolve()
    await settings.flush()
  })
}

for (const delay of ["metadata", "preflight", "queue"]) {
  test(`Set keeps an Original edited during ${delay}`, async (t) => {
    const { settings, adapters, platform, store, set } = await start(t)
    const gate = Promise.withResolvers()
    if (delay === "metadata")
      adapters.platformAdapter.getInfo = () => gate.promise
    if (delay === "preflight")
      adapters.readAppLaunchOptions = () => gate.promise
    if (delay === "queue") store.isLauncherReady = () => gate.promise
    const requests = delay === "queue" ? [set(), set()] : [set()]
    await settle()
    settings.actions.setAppOriginalLaunchOptions("1", "--typed")
    await settings.flush()
    gate.resolve(delay === "preflight" ? store.command : true)
    for (const result of await Promise.all(requests)) {
      assert.equal(result.ok, true)
      assert.equal(result.managed, false)
    }
    assert.equal(platform.data.profiles[1].originalLaunchOptions, "--typed")
    assert.equal(platform.data.profiles[1].state.one, true)
    assert.equal(platform.backups.length, 0)
    assert.equal(store.command, "--custom")
  })
}

test("dispatch binds app, callback and selection even when the caller reuses the event detail", async (t) => {
  const { window, platform, store, get } = await start(t)
  store.command = "launcher"
  const first = Promise.withResolvers(),
    second = Promise.withResolvers()
  const detail = { appid: 1, state: { one: true }, onResult: first.resolve }
  window.dispatchEvent(
    new CustomEvent(shared.setAppLaunchOptionsEventType, { detail }),
  )
  const between = get(1)
  detail.appid = 2
  detail.onResult = second.resolve
  detail.state.one = false
  window.dispatchEvent(
    new CustomEvent(shared.setAppLaunchOptionsEventType, { detail }),
  )
  assert.equal((await first.promise).appid, 1)
  assert.equal((await second.promise).appid, 2)
  assert.equal((await between).launchOptions[0].id, "one")
  assert.equal(platform.data.profiles[1].state.one, true)
  assert.equal(platform.data.profiles[2].state.one, false)
})

for (const late of ["success", "failure"]) {
  test(`a timed-out Set cannot acknowledge a no-op reversal before late ${late}`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const { store, platform, settings, set, get, request } = await start(t)
    store.command = "launcher"
    platform.data.profiles = {
      1: { state: { one: false }, originalLaunchOptions: "" },
    }
    await settings.load()
    const gate = Promise.withResolvers()
    const save = platform.saveSettings.bind(platform)
    platform.saveSettings = async (data) => {
      await gate.promise
      await save(data)
    }
    const first = set()
    const second = request(shared.setAppLaunchOptionsEventType, {
      appid: 1,
      state: { one: false },
    })
    const read = get(1)
    await settle()
    t.mock.timers.tick(5000)
    await settle()
    // The host never replied. The bounded verification window must release
    // the same-app queue without claiming a successful or rejected write.
    t.mock.timers.tick(5000)
    const unconfirmed = await first
    assert.equal(unconfirmed.ok, false)
    assert.match(unconfirmed.error, /unconfirmed/)
    assert.equal(unconfirmed.settingsSaved, undefined)
    assert.equal((await second).ok, false)
    assert.deepEqual((await read).launchOptions, [])
    if (late === "success") gate.resolve()
    else gate.reject(new Error("not saved"))
    await settings.whenWriteSettled()
    assert.equal(
      (await get(1)).launchOptions.length,
      late === "success" ? 1 : 0,
    )
  })
}

test("queued opposite Sets preserve order when the save completes normally", async (t) => {
  const { set, get, request, platform } = await start(t)
  const [first, second, read] = await Promise.all([
    set(),
    request(shared.setAppLaunchOptionsEventType, {
      appid: 1,
      state: { one: false },
    }),
    get(1),
  ])
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.equal(second.managed, true)
  assert.equal(read.launchOptions.length, 0)
  assert.equal(platform.data.profiles[1].state.one, false)
  assert.equal(platform.data.profiles[1].originalLaunchOptions, "--custom")
})

test("Set remains stale when an intervening Original edit is undone", async (t) => {
  const { settings, adapters, set, platform, store } = await start(t)
  const gate = Promise.withResolvers()
  adapters.platformAdapter.getInfo = () => gate.promise
  const setting = set()
  for (const value of ["--typed", ""]) {
    settings.actions.setAppOriginalLaunchOptions("1", value)
    await settings.flush()
  }
  gate.resolve({})
  const reply = await setting
  assert.equal(reply.managed, false)
  assert.equal(store.command, "--custom")
  assert.equal(platform.data.profiles[1].originalLaunchOptions, "")
})
