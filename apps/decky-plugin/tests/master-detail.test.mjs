import assert from "node:assert/strict"
import test from "node:test"
import { VanillaMachine } from "@zag-js/vanilla"
import {
  connect as connectEditor,
  envVarMergeEditorMachine,
} from "../src/core/machines/env-var-merge-editor.ts"
import {
  connect,
  masterDetailMachine,
} from "../src/core/machines/master-detail.ts"
import { setup } from "./core-fixture.mjs"
import { managerItemKey } from "../src/core/shared.ts"
import { settle, startMachine } from "./machine-fixture.mjs"

test("the sidebar and editor catch a load between first render and subscribing", async (t) => {
  const { settings, platform } = setup(t)
  const merge = { id: "flags", name: "FLAGS", delimiter: "," }
  const sidebar = new VanillaMachine(masterDetailMachine, {
    settings,
    collection: "environmentVariableMerges",
  })
  const editor = new VanillaMachine(envVarMergeEditorMachine, {
    settings,
    mode: "edit",
    id: merge.id,
  })
  platform.data = { environmentVariableMerges: [merge] }
  await settings.load()
  sidebar.start()
  editor.start()
  t.after(() => sidebar.stop())
  t.after(() => editor.stop())
  assert.deepEqual(connect(sidebar.service).items, [
    { id: "flags", title: "FLAGS" },
  ])
  assert.deepEqual(connectEditor(editor.service).data, merge)
})

for (const collection of ["launchOptions", "environmentVariableMerges"]) {
  test(`${collection} repairs preexisting malformed IDs without aliasing routes`, async (t) => {
    const { settings, platform } = setup(t)
    platform.data[collection] = [
      { id: 123, name: "Number" },
      { id: "123", name: "String" },
      { name: "Missing" },
      { id: "new", name: "New" },
      { id: "123", name: "Duplicate" },
      { id: 456, name: "Legacy" },
    ]
    platform.data.profiles = { game: { state: { 123: true, 456: false } } }
    const { api } = startMachine(t, masterDetailMachine, connect, {
      settings,
      collection,
    })
    await settings.load()
    const ids = api().items.map(({ id }) => id)
    assert.equal(ids.length, 6)
    assert.ok(ids.every((id) => typeof id === "string" && id))
    assert.equal(new Set(ids.map(managerItemKey)).size, 6)
    assert.equal(ids[1], "123")
    assert.equal(ids[3], "new")
    assert.equal(api().navKey, ids.join("|"))
    for (const id of ids) {
      api().select(id)
      await settle()
      assert.equal(api().isNew, false)
      assert.equal(api().selectedId, id)
    }
    if (collection === "launchOptions")
      assert.deepEqual(settings.persisted().profiles.game.state, {
        123: true,
        [ids[5]]: false,
      })
    await settings.load()
    assert.deepEqual(
      api().items.map((item) => item.id),
      ids,
    )
    if (collection === "launchOptions")
      settings.actions.deleteLaunchOption(ids[0])
    else settings.actions.deleteEnvironmentVariableMerge(ids[0])
    await settings.flush()
    assert.deepEqual(
      platform.data[collection].map((item) => item.id),
      ids.slice(1),
    )
  })

  test(`${collection} sidebar follows settings order and falls back when a selection disappears`, async (t) => {
    const { settings, platform, events } = setup(t)
    await settings.load()
    const { api, send } = startMachine(t, masterDetailMachine, connect, {
      settings,
      collection,
    })
    assert.equal(api().state, "ready")
    assert.equal(api().pendingConfirmation, null)
    assert.equal(api().selectedId, "new")
    assert.equal(api().isNew, true)
    assert.deepEqual(api().items, [])

    const entries = [
      { id: "a", name: "" },
      { id: "b", name: "Beta" },
    ]
    settings.actions.batchCreateLaunchOptions(entries, entries)
    await settings.flush()
    assert.deepEqual(api().items, [
      { id: "b", title: "Beta" },
      { id: "a", title: "Unnamed" },
    ])
    assert.equal(api().navKey, "b|a")
    assert.equal(api().selectedId, "new")
    api().select("b")
    await settle()
    assert.equal(api().isNew, false)
    assert.equal(api().selectedId, "b")
    await send({ type: "SELECT", id: "missing" })
    assert.equal(api().selectedId, "new")
    api().select("a")
    await settle()

    platform.data[collection] = [{ id: "a", name: "Alpha" }]
    platform.changed()
    await settings.load()
    assert.equal(api().selectedId, "a")
    assert.deepEqual(api().items, [{ id: "a", title: "Alpha" }])
    assert.equal(api().navKey, "a")
    platform.data[collection] = []
    platform.changed()
    await settings.load()
    assert.equal(api().selectedId, "new")
    assert.deepEqual(api().items, [])
    assert.deepEqual(events, ["save"])
  })
}

test("local deletes affect only their own sidebar and stopped machines unsubscribe", async (t) => {
  const { settings } = setup(t)
  await settings.load()
  const { actions, store } = settings
  const entries = [{ id: "same" }]
  actions.batchCreateLaunchOptions(entries, entries)
  await settings.flush()
  const sidebar = (collection) =>
    startMachine(t, masterDetailMachine, connect, { settings, collection })
  const options = sidebar("launchOptions")
  const merges = sidebar("environmentVariableMerges")
  options.api().select("same")
  merges.api().select("same")
  await settle()
  actions.deleteLaunchOption("same")
  await settings.flush()
  assert.equal(options.api().selectedId, "new")
  assert.equal(merges.api().selectedId, "same")
  actions.deleteEnvironmentVariableMerge("same")
  await settings.flush()
  assert.equal(merges.api().selectedId, "new")
  options.actor.stop()
  merges.actor.stop()
  assert.equal(store.listeners.size, 0)
})
