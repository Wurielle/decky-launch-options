import assert from "node:assert/strict"
import test from "node:test"
import {
  connect,
  envVarMergeEditorMachine,
} from "../src/machines/env-var-merge-editor.ts"
import { setup } from "./core-fixture.mjs"
import { settle, startMachine } from "./machine-fixture.mjs"

const existing = { id: "path", name: "PATH", delimiter: ":" }

async function editor(t, props = { mode: "edit", id: existing.id }) {
  const fixture = setup(t)
  const { platform, settings } = fixture
  platform.data.environmentVariableMerges = [existing]
  await settings.load()
  const notifications = []
  const machine = startMachine(t, envVarMergeEditorMachine, connect, {
    settings,
    onNotify: (notice) => notifications.push(notice),
    ...props,
  })
  return { ...fixture, ...machine, notifications }
}

test("reopening deletion for the same merge requires fresh approval", async (t) => {
  const { api, events } = await editor(t)
  api().requestDelete()
  await settle()
  const stale = api()
  stale.cancel()
  api().requestDelete()
  await settle()
  stale.confirm()
  stale.cancel()
  await settle()
  assert.deepEqual(events, [])
  assert.equal(api().state, "confirmingDelete")
})

test("a failed deletion cannot replay a queued creation with a duplicate ID", async (t) => {
  const submitted = []
  const { api, settings, platform, notifications } = await editor(t, {
    mode: "create",
    defaultValue: { id: "path", name: "Replacement" },
    onSubmit: (item) => submitted.push(item),
  })
  const original = settings.store.state.environmentVariableMerges
  const draft = api().data
  const save = platform.saveSettings.bind(platform)
  const gate = Promise.withResolvers()
  platform.saveSettings = () => gate.promise
  settings.actions.deleteEnvironmentVariableMerge("path")
  api().submit()
  await settle()
  assert.equal(api().submitting, true)
  platform.saveSettings = save
  gate.reject(new Error("delete failed"))
  await settle()
  assert.deepEqual(settings.store.state.environmentVariableMerges, original)
  assert.deepEqual(platform.data.environmentVariableMerges, original)
  assert.deepEqual(submitted, [])
  assert.equal(notifications.at(-1).tone, "error")
  assert.equal(api().submitting, false)
  assert.deepEqual(api().data, draft)
  settings.actions.deleteEnvironmentVariableMerge("path")
  await settings.flush()
  api().submit()
  await settle()
  assert.deepEqual(submitted, [draft])
})

test("create buffers both fields and resets to a fresh draft after one successful submit", async (t) => {
  const submitted = []
  const { api, send, settings, platform, events, notifications } = await editor(
    t,
    {
      mode: "create",
      defaultValue: { name: "DEFAULT" },
      onSubmit: (data) => submitted.push(data),
    },
  )
  assert.equal(api().state, "idle")
  assert.equal(api().canSubmit, true)
  assert.equal(api().canDelete, false)
  assert.equal(api().data.name, "DEFAULT")
  const id = api().data.id
  api().setField("name", "WINEDLLOVERRIDES")
  api().setField("delimiter", ";")
  api().requestDelete()
  await send({ type: "CHANGE", field: "id", value: existing.id })
  const draft = { id, name: "WINEDLLOVERRIDES", delimiter: ";" }
  assert.deepEqual(api().data, draft)
  assert.equal(api().pendingConfirmation, null)
  assert.deepEqual(settings.store.state.environmentVariableMerges, [existing])
  assert.deepEqual(events, [])

  api().submit()
  await send({ type: "SUBMIT" })
  assert.deepEqual(events, ["save"])
  assert.deepEqual(submitted, [draft])
  assert.deepEqual(platform.data.environmentVariableMerges, [draft, existing])
  assert.notEqual(api().data.id, id)
  assert.equal(api().data.name, "")
  assert.equal(api().data.delimiter, "")
  assert.deepEqual(notifications, [
    {
      tone: "success",
      title: "Environment variable merge added",
      body: "WINEDLLOVERRIDES has been added.",
    },
  ])
})

test("a draft cannot overwrite an existing ID or create duplicate entries", async (t) => {
  const { api, events, notifications } = await editor(t, {
    mode: "create",
    defaultValue: existing,
  })
  api().submit()
  await settle()
  assert.deepEqual(events, [])
  assert.equal(notifications[0].tone, "error")
  assert.deepEqual(api().data, existing)
})

test("a committed create with a durability warning advances the draft exactly once", async (t) => {
  const submitted = []
  const { api, platform, notifications } = await editor(t, {
    mode: "create",
    defaultValue: { name: "First" },
    onSubmit: (data) => submitted.push(data),
  })
  const save = platform.saveSettings.bind(platform)
  platform.saveSettings = async (data) => {
    await save(data)
    platform.saveSettings = save
    throw Error("durability check failed")
  }
  const draft = api().data
  api().submit()
  await settle()
  assert.deepEqual(submitted, [draft])
  assert.equal(api().data.name, "")
  assert.notEqual(api().data.id, draft.id)
  assert.deepEqual(
    notifications.map(({ tone }) => tone),
    ["error"],
  )
  assert.match(notifications[0].title, /warning/i)
  assert.match(notifications[0].body, /durability check failed/)
  api().setField("name", "Second")
  api().submit()
  await settle()
  assert.equal(submitted.length, 2)
  assert.equal(submitted[1].name, "Second")
  assert.deepEqual(platform.data.environmentVariableMerges, [
    submitted[1],
    draft,
    existing,
  ])
})

test("failed create preserves the draft and allows retry", async (t) => {
  const { api, platform, settings, notifications } = await editor(t, {
    mode: "create",
  })
  const save = platform.saveSettings
  platform.saveSettings = async () => {
    throw Error("offline")
  }
  api().setField("name", "FOO")
  const id = api().data.id
  api().submit()
  await settle()
  assert.deepEqual(api().data, { id, name: "FOO", delimiter: "" })
  assert.equal(api().canSubmit, true)
  assert.deepEqual(settings.store.state.environmentVariableMerges, [existing])
  assert.equal(notifications[0].tone, "error")
  assert.match(notifications[0].body, /offline/)
  platform.saveSettings = save
  api().submit()
  await settle()
  assert.equal(platform.data.environmentVariableMerges[0].id, id)
  assert.equal(notifications[1].tone, "success")
})

test("edit saves live without submit and only deletes on confirmation", async (t) => {
  let deletes = 0
  const { api, platform, events, notifications } = await editor(t, {
    mode: "edit",
    id: existing.id,
    onDelete: () => deletes++,
  })
  assert.equal(api().canSubmit, false)
  assert.equal(api().canDelete, true)
  api().submit()
  api().confirm()
  api().setField("name", "")
  api().setField("delimiter", ",")
  await settle()
  const edited = { ...existing, name: "", delimiter: "," }
  assert.deepEqual(platform.data.environmentVariableMerges, [edited])
  assert.deepEqual(api().data, edited)
  assert.deepEqual(events, ["save", "save"])
  assert.deepEqual(notifications, [])

  api().requestDelete()
  await settle()
  assert.equal(api().state, "confirmingDelete")
  assert.deepEqual(api().pendingConfirmation, {
    type: "delete",
    id: existing.id,
    name: "Unnamed",
  })
  api().setField("name", "ignored")
  await settle()
  api().cancel()
  await settle()
  assert.equal(api().state, "idle")
  assert.equal(api().pendingConfirmation, null)
  assert.deepEqual(platform.data.environmentVariableMerges, [edited])
  assert.equal(deletes, 0)
  api().requestDelete()
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().state, "idle")
  assert.equal(api().data, null)
  assert.equal(api().canDelete, false)
  assert.deepEqual(platform.data.environmentVariableMerges, [])
  assert.equal(deletes, 1)
  assert.deepEqual(notifications, [
    {
      tone: "success",
      title: "Environment variable merge removed",
      body: "The environment variable merge has been removed.",
    },
  ])
})

test("deletion reports the reviewed merge name after the editor clears", async (t) => {
  const { api, notifications } = await editor(t)
  api().setField("name", "LD_PRELOAD")
  await settle()
  api().requestDelete()
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().data, null)
  assert.deepEqual(notifications, [
    {
      tone: "success",
      title: "Environment variable merge removed",
      body: "LD_PRELOAD has been removed.",
    },
  ])
})

test("external edits refresh the editor and removal dismisses a stale confirmation", async (t) => {
  const { api, platform, settings, events, notifications } = await editor(t)
  platform.data.environmentVariableMerges = [{ ...existing, name: "EXTERNAL" }]
  platform.changed()
  await settings.load()
  api().requestDelete()
  await settle()
  assert.equal(api().pendingConfirmation.name, "EXTERNAL")
  platform.data.environmentVariableMerges = []
  platform.changed()
  await settings.load()
  await settle()
  assert.equal(api().state, "idle")
  assert.equal(api().data, null)
  assert.equal(api().pendingConfirmation, null)
  api().confirm()
  api().setField("name", "missing")
  api().requestDelete()
  await settle()
  assert.equal(api().state, "idle")
  assert.deepEqual(events, [])
  assert.deepEqual(notifications, [])
})

for (const replacement of [
  { ...existing, name: "FILES" },
  { ...existing, delimiter: ";" },
]) {
  test(`reimporting ${replacement.name} with delimiter ${replacement.delimiter} invalidates the old deletion`, async (t) => {
    const { api, settings, platform, notifications } = await editor(t)
    api().requestDelete()
    await settle()
    const old = api()
    settings.actions.batchCreateLaunchOptions([], [replacement])
    await settings.flush()
    await settle()
    assert.equal(api().pendingConfirmation, null)
    old.confirm()
    await settle()
    assert.deepEqual(platform.data.environmentVariableMerges, [replacement])
    assert.deepEqual(notifications, [])
    api().requestDelete()
    await settle()
    api().confirm()
    await settle()
    assert.deepEqual(platform.data.environmentVariableMerges, [])
  })
}

test("a replacement before the queued confirmation runs cannot be deleted", async (t) => {
  const { api, platform, settings } = await editor(t)
  const replacement = { ...existing, delimiter: ";" }
  api().requestDelete()
  await settle()
  api().confirm()
  settings.actions.batchCreateLaunchOptions([], [replacement])
  await settle()
  assert.deepEqual(platform.data.environmentVariableMerges, [replacement])
  assert.equal(api().pendingConfirmation, null)
})

test("a queued delete cannot remove the original merge after a failed rename", async (t) => {
  const { api, platform, settings, notifications } = await editor(t)
  const gate = Promise.withResolvers()
  const save = platform.saveSettings
  platform.saveSettings = () => gate.promise
  api().setField("name", "TMP")
  api().requestDelete()
  await settle()
  assert.equal(api().pendingConfirmation.name, "TMP")
  api().confirm()
  await settle()
  assert.equal(api().data, null)
  platform.saveSettings = save
  gate.reject(Error("rename failed"))
  await assert.rejects(settings.flush(), /merge changed/i)
  await settle()
  assert.deepEqual(api().data, existing)
  assert.deepEqual(platform.data.environmentVariableMerges, [existing])
  assert.deepEqual(
    notifications.map(({ tone }) => tone),
    ["error", "error"],
  )
})

test("edit and delete failures restore the saved record and report each error", async (t) => {
  const { api, platform, notifications } = await editor(t)
  platform.saveSettings = async () => {
    throw Error("read-only")
  }
  api().setField("delimiter", ",")
  await settle()
  assert.deepEqual(api().data, existing)
  api().requestDelete()
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().state, "idle")
  assert.deepEqual(api().data, existing)
  assert.equal(api().canDelete, true)
  assert.deepEqual(
    notifications.map((n) => n.tone),
    ["error", "error"],
  )
  assert.match(notifications[0].title, /update/)
  assert.match(notifications[1].title, /delete/)
})
