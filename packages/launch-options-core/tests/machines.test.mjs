import assert from "node:assert/strict"
import test from "node:test"
import {
  activeViewId,
  appLaunchOptionsMachine,
  connectAppLaunchOptions,
  connectLaunchOptionEditor,
  connectMasterDetail,
  launchOptionEditorMachine,
  masterDetailMachine,
} from "../src/machines/index.ts"
import { launchOptionFactory } from "../src/shared.ts"
import { appId, profileKey, setup } from "./core-fixture.mjs"
import { settle, startMachine } from "./machine-fixture.mjs"

test("Inactive needs a verified unmanaged launcher target and settled automatic requests for this app", async (t) => {
  const fixture = setup(t)
  const { sync, store, events, settings } = fixture
  const gate = Promise.withResolvers()
  fixture.platform.loadSettings = () => gate.promise
  const { api } = startMachine(
    t,
    appLaunchOptionsMachine,
    connectAppLaunchOptions,
    {
      ...fixture,
      appId,
    },
  )
  const visible = () => api().showInactiveAutoManageWarning
  await settle()
  assert.equal(visible(), false)
  gate.resolve({})
  await settle()
  assert.equal(visible(), true)
  for (const change of [
    { status: "loading" },
    { status: "unknown" },
    { status: "managed" },
    { isAuthoritative: false },
    { autoManageScopeId: "unknown" },
  ]) {
    store.emit(change)
    await settle()
    assert.equal(visible(), false)
  }
  store.emit()
  await settle()
  store.capabilities.manualApply = false
  assert.equal(visible(), false)
  store.capabilities.manualApply = true
  const finishOther = sync.beginAutomaticApply("unrelated")
  assert.equal(visible(), true)
  const finishFirst = sync.beginAutomaticApply(api().profileKey)
  const finishSecond = sync.beginAutomaticApply(api().profileKey)
  finishFirst()
  assert.equal(visible(), false)
  finishSecond()
  assert.equal(visible(), true)
  finishOther()
  settings.isWritePending = () => true
  assert.equal(visible(), false)
  assert.deepEqual(events, [])
})

async function disabledApp(t, options) {
  const fixture = setup(t, options)
  fixture.store.capabilities.applyOnEnable = true
  fixture.platform.data.profiles = {
    [profileKey]: {
      state: {},
      originalLaunchOptions: "--saved",
      disableAutoManageLaunchOptions: true,
    },
  }
  const messages = []
  const { api } = startMachine(
    t,
    appLaunchOptionsMachine,
    connectAppLaunchOptions,
    {
      ...fixture,
      appId,
      onNotify: (message) => messages.push(message),
    },
  )
  await settle()
  assert.equal(api().disableAutoManage, true)
  return { ...fixture, api, messages }
}

test("re-enabling waits for its own save and protects Original on empty-field Apply and retry", async (t) => {
  const { api, sync, events, store, platform, messages } = await disabledApp(t)
  store.command = ""
  store.emit()
  await settle()
  const gate = Promise.withResolvers()
  const save = platform.saveSettings.bind(platform)
  platform.saveSettings = async (data) => {
    await gate.promise
    await save(data)
  }
  store.writeAppCommandIfCurrent = async () => {
    throw new Error("Steam refused")
  }
  api().setDisableAutoManage(false)
  await settle()
  assert.equal(sync.isAutomaticApplyPending(profileKey), true)
  assert.equal(api().showInactiveAutoManageWarning, false)
  api().apply()
  await settle()
  assert.equal(api().state, "ready")
  await sync.autoApplyIfEligible(appId)
  assert.deepEqual(events, [])
  assert.deepEqual(messages, [])
  gate.resolve()
  await settle()
  assert.equal(sync.isAutomaticApplyPending(profileKey), false)
  assert.equal(api().showInactiveAutoManageWarning, true)
  assert.equal(messages[0].title, "Failed to apply DLO command")
  assert.equal(messages[0].body, "Steam refused")
  assert.equal(api().originalLaunchOptions, "--saved")
  delete store.writeAppCommandIfCurrent
  api().apply()
  await settle()
  assert.deepEqual(events, ["save", "write"])
  assert.equal(
    platform.data.profiles[profileKey].originalLaunchOptions,
    "--saved",
  )
  assert.equal(store.command, "launcher")
})

for (const reason of [
  "scope",
  "account",
  "reload",
  "field",
  "wrapper",
  "unverified",
  "host",
]) {
  test(
    "re-enabling skips an unsafe or host-managed Apply: " + reason,
    async (t) => {
      let active = true
      const { api, sync, events, store, settings, platform, preferences } =
        await disabledApp(t, { isActive: () => active })
      if (reason === "host") delete store.capabilities.applyOnEnable
      if (reason === "wrapper") {
        store.command = "launcher --wrapper"
        store.emit()
      }
      if (reason === "unverified") store.emit({ isAuthoritative: false })
      const gate = Promise.withResolvers()
      sync.deferApplyUntil(gate.promise)
      api().setDisableAutoManage(false)
      await settle()
      if (reason === "scope")
        preferences.setState((p) => {
          p.autoManageByScope.games = false
        })
      if (reason === "account") active = false
      if (reason === "reload") settings.dispose()
      if (reason === "field") store.command = "--new"
      gate.resolve()
      await settle()
      assert.deepEqual(events, ["save"])
      assert.equal(sync.isAutomaticApplyPending(profileKey), false)
      assert.equal(
        platform.data.profiles[profileKey].originalLaunchOptions,
        "--saved",
      )
    },
  )
}

test("opting back out keeps Inactive hidden until launcher readiness settles", async (t) => {
  const { api, sync, store, events } = await disabledApp(t)
  const gate = Promise.withResolvers()
  store.isLauncherReady = () => gate.promise
  api().setDisableAutoManage(false)
  await settle()
  api().setDisableAutoManage(true)
  await settle()
  assert.equal(api().disableAutoManage, true)
  assert.equal(sync.isAutomaticApplyPending(profileKey), true)
  assert.equal(api().showInactiveAutoManageWarning, false)
  gate.resolve(true)
  await settle()
  assert.equal(sync.isAutomaticApplyPending(profileKey), false)
  assert.equal(api().showInactiveAutoManageWarning, true)
  assert.deepEqual(events, ["save", "save"])
})

test("a failed opt-out cannot turn a replayed no-op into an opt-in", async (t) => {
  const { api, store, events, platform, messages } = await disabledApp(t)
  store.capabilities.applyOnEnable = false
  api().setDisableAutoManage(false)
  await settle()
  store.capabilities.applyOnEnable = true
  events.length = 0
  const gate = Promise.withResolvers()
  platform.saveSettings = () => gate.promise
  api().setDisableAutoManage(true)
  await settle()
  api().setDisableAutoManage(false)
  await settle()
  gate.reject(new Error("Save refused"))
  await settle()
  assert.equal(api().disableAutoManage, false)
  assert.equal(messages[0].title, "Failed to save launch options")
  assert.deepEqual(events, [])
})

test("a second opt-in supersedes an earlier request and backs up the live field once", async (t) => {
  const { api, sync, store, events, platform, messages } = await disabledApp(t)
  const gate = Promise.withResolvers()
  let checks = 0
  store.isLauncherReady = async () => (++checks === 1 ? gate.promise : true)
  api().setDisableAutoManage(false)
  await settle()
  assert.equal(checks, 1)
  api().setDisableAutoManage(true)
  api().setDisableAutoManage(false)
  api().setDisableAutoManage(false)
  await settle()
  gate.resolve(true)
  await settle()
  assert.equal(checks, 2)
  assert.equal(sync.isAutomaticApplyPending(profileKey), false)
  assert.equal(
    platform.data.profiles[profileKey].originalLaunchOptions,
    "--custom",
  )
  assert.deepEqual(
    events.filter((event) => event !== "save"),
    ["backup", "write"],
  )
  assert.deepEqual(messages, [])
})

test("Home tab is a host preference used only when opening app details", async (t) => {
  const fixture = setup(t)
  const { preferences, settings, platform, events } = fixture
  const open = () =>
    startMachine(t, appLaunchOptionsMachine, connectAppLaunchOptions, {
      ...fixture,
      appId,
    }).api
  assert.equal(preferences.state.defaultTab, "local")
  for (const defaultTab of ["global", "__active", null, 1]) {
    platform.preferences.load = () => ({
      defaultTab,
      launchOptionSort: "local-alphabetical",
    })
    preferences.reload()
    assert.equal(preferences.state.defaultTab, "local")
  }
  assert.equal(platform.preferences.saved, undefined)
  await settings.load()
  const first = open()
  await settle()
  assert.equal(first().activeTab, "local")
  first().selectTab("__advanced")
  await settle()
  preferences.setState((draft) => {
    draft.defaultTab = "active"
  })
  assert.equal(platform.preferences.saved.defaultTab, "active")
  assert.equal(
    platform.preferences.saved.launchOptionSort,
    "local-alphabetical",
  )
  platform.preferences.load = () => platform.preferences.saved
  preferences.reload()
  await settle()
  assert.equal(first().activeTab, "__advanced")
  const next = open()
  await settle()
  assert.equal(next().tabCounts[activeViewId], 0)
  assert.equal(next().activeTab, activeViewId)
  next().selectTab("global")
  await settle()
  assert.equal(next().activeTab, "global")
  assert.deepEqual(events, [])
})

test("deleting the last value clears the editor, sidebar selection and group tab together", async (t) => {
  const { settings, store, sync, platform, preferences } = setup(t)
  platform.data.launchOptions = ["one", "two"].map((id) =>
    launchOptionFactory({
      id,
      name: "Quality",
      group: "Graphics",
      valueId: "quality",
    }),
  )
  await settings.load()
  const { api: app } = startMachine(
    t,
    appLaunchOptionsMachine,
    connectAppLaunchOptions,
    {
      settings,
      store,
      sync,
      platform,
      preferences,
      appId,
    },
  )
  const { api: sidebar } = startMachine(
    t,
    masterDetailMachine,
    connectMasterDetail,
    {
      settings,
      collection: "launchOptions",
    },
  )
  const { api: editor } = startMachine(
    t,
    launchOptionEditorMachine,
    connectLaunchOptionEditor,
    {
      settings,
      mode: "edit",
      launchOptionId: "one",
    },
  )
  await settle()
  app().selectTab("Graphics")
  sidebar().select("one")
  editor().requestDeleteValue("one")
  await settle()
  assert.equal(sidebar().selectedId, "one")
  assert.equal(app().activeTab, "Graphics")
  editor().confirm()
  await settle()
  assert.equal(editor().activeId, "two")
  assert.equal(sidebar().selectedId, "new")
  assert.equal(app().activeTab, "Graphics")

  sidebar().select("two")
  editor().requestDeleteValue("two")
  await settle()
  assert.equal(sidebar().selectedId, "two")
  editor().confirm()
  await settle()
  await settings.flush()
  assert.equal(editor().activeId, undefined)
  assert.equal(sidebar().selectedId, "new")
  assert.equal(app().activeTab, "local")
  assert.deepEqual(platform.data.launchOptions, [])
})
