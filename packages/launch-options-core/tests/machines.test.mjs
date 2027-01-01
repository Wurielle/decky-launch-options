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
import { appId, setup } from "./core-fixture.mjs"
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
