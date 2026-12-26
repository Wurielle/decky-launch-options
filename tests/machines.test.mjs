import assert from "node:assert/strict"
import test from "node:test"
import {
  appLaunchOptionsMachine,
  connectAppLaunchOptions,
  connectLaunchOptionEditor,
  connectMasterDetail,
  launchOptionEditorMachine,
  masterDetailMachine,
} from "../src/core/machines/index.ts"
import { launchOptionFactory } from "../src/core/shared.ts"
import { appId, setup } from "./core-fixture.mjs"
import { settle, startMachine } from "./machine-fixture.mjs"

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
