import assert from "node:assert/strict"
import test from "node:test"
import { appId, setup } from "./core-fixture.mjs"
import {
  appLaunchOptionsMachine,
  connect,
} from "../src/machines/app-launch-options.ts"
import { settle, startMachine } from "./machine-fixture.mjs"
import { profileFactory } from "../src/shared.ts"

test("prototype names are ordinary option and profile keys across writes and reloads", async (t) => {
  const { settings, platform } = setup(t)
  const { actions } = settings
  const keys = ["constructor", "toString", "__proto__", "hasOwnProperty"]
  platform.data.launchOptions = keys.map((id) => ({ id, on: "--" + id }))
  await settings.load()
  for (const key of keys) {
    assert.equal(actions.getAppLaunchOptionState(key, key), false)
    assert.deepEqual(actions.getAppActiveLocalLaunchOptions(key), [])
    actions.setAppLaunchOptionState(key, key, true)
    actions.setAppOriginalLaunchOptions(key, "original " + key)
    actions.setAppDisableAutoManageLaunchOptions(key, true)
    actions.setAppOverrideCommandEnabled(key, true)
    actions.setAppOverrideCommand(key, "override " + key)
    await settings.flush()
  }
  platform.data = JSON.parse(JSON.stringify(platform.data))
  platform.changed()
  await settings.load()
  for (const key of keys) {
    assert.equal(Object.hasOwn(platform.data.profiles, key), true)
    assert.deepEqual(platform.data.profiles[key].state, { [key]: true })
    assert.deepEqual(
      actions.getAppActiveLocalLaunchOptions(key).map((item) => item.id),
      [key],
    )
    assert.equal(actions.getAppOriginalLaunchOptions(key), "original " + key)
    assert.equal(actions.getAppOverrideCommand(key), "override " + key)
    assert.equal(actions.getAppDisableAutoManageLaunchOptions(key), true)
    assert.equal(actions.getAppOverrideCommandEnabled(key), true)
    actions.setAppDisableAutoManageLaunchOptions(key, false)
    actions.setAppOverrideCommandEnabled(key, false)
    actions.setAppLaunchOptionState(key, key, false)
    await settings.flush()
    assert.equal(actions.getAppLaunchOptionState(key, key), false)
    assert.equal(actions.getAppDisableAutoManageLaunchOptions(key), false)
    assert.equal(actions.getAppOverrideCommandEnabled(key), false)
  }
  assert.equal(
    Object.getPrototypeOf(settings.store.state.profiles),
    Object.prototype,
  )
  assert.equal(Object.hasOwn(Object.prototype, "state"), false)
})

test("dropdown defaults ignore inherited keys and preserve explicit prototype-named selections", async (t) => {
  const { settings, platform } = setup(t)
  const { actions } = settings
  const key = "__proto__"
  platform.data.launchOptions = [
    { id: key, valueId: "mode", on: "--a" },
    { id: "constructor", valueId: "mode", fallbackValue: true, on: "--b" },
    { id: "toString", enableGlobally: true, on: "--c" },
  ]
  await settings.load()
  actions.setAppOriginalLaunchOptions(key, "keep")
  await settings.flush()
  assert.equal(actions.getAppLaunchOptionState(key, "constructor"), true)
  assert.deepEqual(
    actions.getAppActiveGlobalLaunchOptions(key).map((item) => item.id),
    ["toString"],
  )
  actions.setAppValueIdState(key, "mode", key)
  await settings.flush()
  assert.deepEqual(platform.data.profiles[key].state, { [key]: true })
  actions.setAppLaunchOptionState(key, "constructor", false)
  await settings.flush()
  assert.deepEqual(platform.data.profiles[key].state, { [key]: false })
  actions.deleteLaunchOption(key)
  await settings.flush()
  assert.deepEqual(platform.data.profiles[key].state, { constructor: false })
  assert.equal(actions.getAppLaunchOptionState(key, "constructor"), false)
  actions.deleteLaunchOptionsByValueId("mode")
  await settings.flush()
  assert.deepEqual(platform.data.profiles[key].state, {})
})

for (const batch of [false, true]) {
  test(`deleting the Off marker by ${batch ? "group" : "value"} preserves an opt-out across reimport`, async (t) => {
    const { settings, platform } = setup(t)
    const { actions } = settings
    const a = { id: "a", group: "old", valueId: "quality" }
    const b = { id: "b", group: "old", valueId: "quality" }
    platform.data.launchOptions = [
      a,
      b,
      { id: "c", valueId: "quality", enableGlobally: true },
    ]
    platform.data.profiles = {
      selected: profileFactory({ state: { a: true } }),
      other: profileFactory({ state: { a: false, c: true } }),
      untouched: profileFactory(),
    }
    await settings.load()
    actions.setAppLaunchOptionState("off", "c", false)
    await settings.flush()
    assert.deepEqual(platform.data.profiles.off.state, { a: false })
    if (batch) actions.deleteLaunchOptionsByIds(["a", "b"], { group: "old" })
    else actions.deleteLaunchOption("a")
    await settings.flush()
    assert.deepEqual(platform.data.profiles.off.state, {
      [batch ? "c" : "b"]: false,
    })
    assert.deepEqual(platform.data.profiles.selected.state, {})
    assert.deepEqual(platform.data.profiles.other.state, { c: true })
    assert.deepEqual(platform.data.profiles.untouched.state, {})
    actions.batchCreateLaunchOptions([a, b])
    await settings.flush()
    assert.equal(actions.getAppLaunchOptionState("off", "c"), false)
    assert.equal(actions.getAppLaunchOptionState("untouched", "c"), true)
    actions.deleteLaunchOptionsByValueId("quality")
    await settings.flush()
    for (const profile of Object.values(platform.data.profiles))
      assert.deepEqual(profile.state, {})
  })
}

test("an opaque adapter key and imported toggle IDs stay independent in the live app UI", async (t) => {
  const fixture = setup(t)
  const { store, settings } = fixture
  const key = "constructor"
  store.toProfileKey = () => key
  const snapshot = store.snapshot.bind(store)
  store.snapshot = () => ({ ...snapshot(), profileKey: key })
  await settings.load()
  settings.actions.batchCreateLaunchOptions([
    { id: "constructor", on: "--a" },
    { id: "__proto__", on: "--b" },
  ])
  await settings.flush()
  const { api } = startMachine(t, appLaunchOptionsMachine, connect, {
    ...fixture,
    appId,
  })
  await settle()
  assert.equal(api().tabCounts.local, 0)
  assert.ok(api().localItems.every((item) => item.isChecked === false))
  api().toggleOption("__proto__", true)
  await settle()
  assert.equal(api().tabCounts.local, 1)
  assert.deepEqual(settings.persisted().profiles[key].state, {
    ["__proto__"]: true,
  })
  api().toggleOption("constructor", true)
  await settle()
  await settings.load()
  assert.equal(api().tabCounts.local, 2)
  assert.ok(api().localItems.every((item) => item.isChecked === true))
})

test("selection reset requires a current confirmation and rolls back a failed save", async (t) => {
  const fixture = setup(t)
  const { platform, settings, events, store } = fixture
  const key = store.toProfileKey(appId)
  platform.data.launchOptions = [{ id: "sample", on: "--sample" }]
  platform.data.profiles = {
    [key]: profileFactory({
      state: { sample: true },
      originalLaunchOptions: "keep",
    }),
  }
  const notices = []
  await settings.load()
  const { api } = startMachine(t, appLaunchOptionsMachine, connect, {
    ...fixture,
    appId,
    onNotify: (notice) => notices.push(notice),
  })
  await settle()
  api().resetSelection()
  await settle()
  const first = api()
  assert.deepEqual(first.pendingConfirmation, { type: "resetSelection" })
  first.cancel()
  await settle()
  assert.equal(api().pendingConfirmation, null)
  api().resetSelection()
  await settle()
  first.confirm()
  await settle()
  assert.equal(api().pendingConfirmation.type, "resetSelection")
  assert.equal(events.length, 0)
  const save = platform.saveSettings
  platform.saveSettings = async () => {
    throw new Error("storage full")
  }
  api().confirm()
  await settle()
  assert.equal(api().pendingConfirmation, null)
  assert.equal(notices.at(-1).title, "Failed to save launch options")
  assert.equal(notices.at(-1).body, "storage full")
  assert.deepEqual(settings.store.state.profiles[key].state, { sample: true })
  platform.saveSettings = save
  api().resetSelection()
  await settle()
  const last = api()
  last.confirm()
  last.confirm()
  await settle()
  assert.deepEqual(events, ["save"])
  assert.deepEqual(platform.data.profiles[key].state, {})
  assert.equal(platform.data.profiles[key].originalLaunchOptions, "keep")
})
