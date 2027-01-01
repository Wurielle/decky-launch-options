import assert from "node:assert/strict"
import test from "node:test"

import {
  connect,
  launchOptionEditorMachine,
} from "../src/machines/launch-option-editor.ts"
import { launchOptionFactory, profileFactory } from "../src/shared.ts"
import {
  connect as connectRecipe,
  recipeImportMachine,
} from "../src/machines/recipe-import.ts"
import { setup, appId, profileKey } from "./core-fixture.mjs"
import { startMachine, settle } from "./machine-fixture.mjs"

async function editor(
  t,
  props = {},
  options = [
    {
      id: "a",
      name: "Version",
      group: "Tools",
      valueId: "version",
      valueName: "First",
      priority: 4,
    },
    { id: "other", name: "Other", group: "Apps", valueId: "channel" },
    {
      id: "b",
      name: "Version",
      group: "Tools",
      valueId: "version",
      fallbackValue: true,
      on: "--second",
    },
    { id: "c", name: "Version", valueId: "version" },
  ],
) {
  const fixture = setup(t)
  const { platform, settings } = fixture
  platform.data.launchOptions = options.map(launchOptionFactory)
  platform.data.profiles = {
    [profileKey]: profileFactory({ state: { a: true, b: false, other: true } }),
  }
  await settings.load()
  const notifications = []
  const machine = startMachine(t, launchOptionEditorMachine, connect, {
    settings,
    ...(props.mode === "create" ? {} : { mode: "edit", launchOptionId: "a" }),
    onNotify: (n) => notifications.push(n),
    ...props,
  })
  const find = (id) =>
    settings.store.state.launchOptions.find((item) => item.id === id)
  return { ...fixture, ...machine, notifications, find }
}

test("a stale global enable dialog cannot approve or dismiss a delete", async (t) => {
  const { api, events, find } = await editor(t)
  api().setField("enableGlobally", true)
  await settle()
  const stale = api()
  stale.cancel()
  api().requestDelete()
  await settle()
  stale.confirm()
  stale.cancel()
  await settle()
  assert.ok(find("a"))
  assert.deepEqual(events, [])
  assert.equal(api().pendingConfirmation.type, "delete")
})

test("a failed deletion cannot replay a queued creation with a duplicate ID", async (t) => {
  const submitted = []
  const { api, settings, platform, notifications } = await editor(t, {
    mode: "create",
    defaultValue: { id: "a", name: "Replacement" },
    onSubmit: (item) => submitted.push(item),
  })
  const original = settings.store.state.launchOptions
  const draft = api().data
  const save = platform.saveSettings.bind(platform)
  const gate = Promise.withResolvers()
  platform.saveSettings = () => gate.promise
  settings.actions.deleteLaunchOption("a")
  api().submit()
  await settle()
  assert.equal(api().submitting, true)
  platform.saveSettings = save
  gate.reject(new Error("delete failed"))
  await settle()
  assert.deepEqual(settings.store.state.launchOptions, original)
  assert.deepEqual(platform.data.launchOptions, original)
  assert.deepEqual(submitted, [])
  assert.equal(notifications.at(-1).tone, "error")
  assert.equal(api().submitting, false)
  assert.deepEqual(api().data, draft)
  settings.actions.deleteLaunchOption("a")
  await settings.flush()
  api().submit()
  await settle()
  assert.deepEqual(submitted, [draft])
})

test("create buffers fields, requires confirmation, and submits once before resetting", async (t) => {
  const submitted = []
  const { api, events, find, notifications } = await editor(t, {
    mode: "create",
    defaultValue: { group: "Tools" },
    onSubmit: (option) => submitted.push(option),
  })
  const id = api().data.id
  assert.equal(api().state, "idle")
  api().requestDelete()
  api().toggleAdvanced()
  api().setField("name", "Test")
  api().setField("enableGlobally", true)
  api().submit()
  await settle()
  assert.equal(api().showAdvanced, true)
  assert.equal(api().state, "confirmingGlobalEnable")
  assert.deepEqual(api().pendingConfirmation, { type: "globalEnable", id })
  api().cancel()
  await settle()
  assert.equal(api().pendingConfirmation, null)
  assert.equal(api().data.enableGlobally, false)
  api().setField("enableGlobally", true)
  await settle()
  api().confirm()
  api().setPriorityInput("-7")
  await settle()
  assert.equal(api().data.enableGlobally, true)
  assert.deepEqual(events, [])
  api().submit()
  api().submit()
  await settle()
  assert.deepEqual(events, ["save"])
  assert.deepEqual(submitted, [find(id)])
  assert.equal(find(id).group, "Tools")
  assert.equal(find(id).priority, -7)
  assert.equal(find(id).name, "Test")
  assert.notEqual(api().data.id, id)
  assert.equal(api().data.group, "")
  assert.equal(api().priorityInput, "")
  assert.deepEqual(notifications, [
    {
      tone: "success",
      title: "Launch option added",
      body: "Test has been added.",
    },
  ])
})

test("a late create preserves a new partial priority input without closing the form", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const submitted = []
  const { api, platform } = await editor(t, {
    mode: "create",
    defaultValue: { name: "First" },
    onSubmit: (data) => submitted.push(data),
  })
  const save = platform.saveSettings.bind(platform)
  const gate = Promise.withResolvers()
  platform.saveSettings = async (data) => {
    await gate.promise
    await save(data)
  }
  const first = api().data
  api().submit()
  await settle()
  t.mock.timers.tick(5000)
  await settle()
  api().setPriorityInput("-")
  await settle()
  gate.resolve()
  await settle()
  assert.deepEqual(submitted, [])
  assert.notEqual(api().data.id, first.id)
  assert.equal(api().priorityInput, "-")
  api().setPriorityInput("-8")
  api().submit()
  await settle()
  assert.equal(submitted.length, 1)
  assert.equal(submitted[0].priority, -8)
  assert.deepEqual(platform.data.launchOptions.slice(0, 2), [
    submitted[0],
    first,
  ])
})

test("live global enable clears profile selections only after confirmation and prefers fallback", async (t) => {
  const { api, settings, find, events } = await editor(t)
  api().setField("enableGlobally", true)
  await settle()
  api().cancel()
  await settle()
  assert.deepEqual(events, [])
  api().setField("enableGlobally", true)
  await settle()
  api().confirm()
  await settle()
  assert.equal(find("a").enableGlobally, false)
  assert.equal(find("b").enableGlobally, true)
  assert.equal(api().enableGlobally, true)
  assert.deepEqual(settings.persisted().profiles[profileKey].state, {
    other: true,
  })
  api().setField("enableGlobally", false)
  await settle()
  assert.equal(api().state, "idle")
  assert.equal(find("b").enableGlobally, false)
})

test("quick-select tracks current settings while rename, duplicate and group deletion stay scoped", async (t) => {
  const { api, settings, find, notifications } = await editor(t, {
    deleteByValueId: true,
  })
  assert.deepEqual(api().groupOptions, ["", "Apps", "Tools"])
  assert.deepEqual(api().valueIdOptions, ["", "channel", "version"])
  api().setField("valueId", "channel")
  await settle()
  settings.actions.createLaunchOption(
    launchOptionFactory({ id: "late", valueId: "channel", group: "Games" }),
  )
  await settle()
  assert.deepEqual(api().groupOptions, ["", "Apps", "Games", "Tools"])
  assert.deepEqual(api().valueIdOptions, ["", "channel"])
  assert.deepEqual(api().syncedLaunchOptionIds, ["a", "b", "c"])
  api().duplicateValue("b")
  api().setField("group", "New")
  await settle()
  assert.equal(api().siblings.length, 4)
  assert.ok(api().siblings.every((item) => item.group === "New"))
  assert.equal(find("other").group, "Apps")
  assert.equal(find("late").group, "Games")
  api().requestDelete()
  await settle()
  assert.equal(api().state, "confirmingDelete")
  assert.equal(api().pendingConfirmation.type, "delete")
  assert.equal(api().pendingConfirmation.deleteGroup, true)
  assert.equal(api().pendingConfirmation.ids.length, 4)
  api().cancel()
  await settle()
  assert.ok(find("a"))
  api().requestDelete()
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().data, undefined)
  assert.deepEqual(notifications, [
    {
      tone: "success",
      title: "Launch options removed",
      body: "4 launch options have been removed.",
    },
  ])
  assert.deepEqual(
    settings.persisted().launchOptions.map((item) => item.id),
    ["late", "other"],
  )
  assert.deepEqual(settings.persisted().profiles[profileKey].state, {
    other: true,
  })
})

test("priority keeps a partial minus, resets on blur, and follows external edits", async (t) => {
  const { api, settings, find } = await editor(t)
  assert.equal(api().priorityInput, "4")
  api().setPriorityInput("-")
  await settle()
  assert.equal(api().priorityInput, "-")
  assert.equal(find("a").priority, 4)
  api().blurPriority()
  await settle()
  assert.equal(api().priorityInput, "")
  assert.equal(find("b").priority, 0)
  api().setPriorityInput("bad")
  api().blurPriority()
  await settle()
  assert.equal(api().priorityInput, "")
  api().setPriorityInput("-2")
  await settle()
  assert.equal(find("b").priority, -2)
  api().setPriorityInput("-")
  await settle()
  settings.actions.updateLaunchOption(find("a"), "priority", 9)
  await settle()
  assert.equal(api().priorityInput, "9")
})

// Vanilla Zag commits all context immediately. Delay ordinary bindables through
// the current event batch to exercise the reads that must also work in React.
const batchedEditor = {
  ...launchOptionEditorMachine,
  context(params) {
    return launchOptionEditorMachine.context({
      ...params,
      bindable(props) {
        const field = params.bindable(props)
        if (props().sync) return field
        return {
          ...field,
          set: (value) => queueMicrotask(() => field.set(value)),
        }
      },
    })
  },
}

test("batched priority blur and submit read the latest input", async (t) => {
  const { settings } = setup(t)
  await settings.load()
  const { api } = startMachine(t, batchedEditor, connect, {
    settings,
    mode: "create",
    defaultValue: { priority: 4 },
  })
  api().setPriorityInput("-")
  api().blurPriority()
  api().submit()
  await settle()
  assert.equal(settings.persisted().launchOptions[0].priority, 0)
  api().setPriorityInput("-")
  await settle()
  api().setPriorityInput("-8")
  api().blurPriority()
  api().submit()
  await settle()
  assert.equal(settings.persisted().launchOptions[0].priority, -8)
})

test("batched removals retarget twice and a duplicate joins same-tick rename and delete", async (t) => {
  const { settings, platform } = setup(t)
  platform.data.launchOptions = ["a", "b", "c"].map((id) =>
    launchOptionFactory({ id, valueId: "version" }),
  )
  await settings.load()
  const { api } = startMachine(t, batchedEditor, connect, {
    settings,
    mode: "edit",
    launchOptionId: "a",
    deleteByValueId: true,
  })
  await settle()
  settings.actions.deleteLaunchOption("a")
  settings.actions.deleteLaunchOption("c")
  await settle()
  assert.equal(api().activeId, "b")
  api().duplicateValue("b")
  api().setField("name", "New")
  api().requestDelete()
  await settle()
  assert.deepEqual(
    api().siblings.map((item) => item.name),
    ["New", "New"],
  )
  assert.deepEqual(
    api().pendingConfirmation.ids,
    api().siblings.map((item) => item.id),
  )
  api().confirm()
  await settle()
  assert.deepEqual(settings.persisted().launchOptions, [])
})

test("dropdown uses reverse display order, unique copies, fallback and bounded moves", async (t) => {
  const { api, events, find } = await editor(t)
  const ids = () => api().siblings.map((item) => item.id)
  assert.deepEqual(ids(), ["c", "b", "a"])
  api().moveValue("c", -1)
  api().moveValue("a", 1)
  api().moveValue("other", 1)
  api().duplicateValue("other")
  api().requestDeleteValue("other")
  await settle()
  assert.deepEqual(events, [])
  api().moveValue("c", 1)
  api().setFallback("a", true)
  await settle()
  assert.deepEqual(ids(), ["b", "c", "a"])
  assert.equal(find("a").fallbackValue, true)
  assert.equal(find("b").fallbackValue, false)
  api().duplicateValue("b")
  api().duplicateValue("b")
  await settle()
  assert.equal(new Set(ids()).size, 5)
  assert.deepEqual(
    api()
      .siblings.slice(-2)
      .map((item) => item.valueName),
    ["--second (Copy)", "--second (Copy 2)"],
  )
})

function nestedEditor(t, settings, launchOptionId) {
  return startMachine(t, launchOptionEditorMachine, connect, {
    settings,
    mode: "edit",
    launchOptionId,
    commonOnly: false,
    syncCommonFields: false,
  })
}

function holdNextSave(platform) {
  const gate = Promise.withResolvers()
  const save = platform.saveSettings
  platform.saveSettings = async (data) => {
    platform.saveSettings = save
    await gate.promise
    await save.call(platform, data)
  }
  return gate
}

for (const timing of ["dispatch", "replay"]) {
  test(`reorder checks the reviewed dropdown on ${timing} after a failed move between groups`, async (t) => {
    const { api, settings, platform } = await editor(t, {}, [
      { id: "a", valueId: "version" },
      { id: "b", valueId: "version" },
      { id: "c", valueId: "channel" },
      { id: "d", valueId: "version" },
    ])
    const nested = nestedEditor(t, settings, "b")
    nested.api().setField("valueId", "channel")
    await settle()
    const before = settings.persisted()
    const gate = holdNextSave(platform)
    nested.api().setField("valueId", "version")
    await settle()
    const rendered = api()
    assert.deepEqual(
      rendered.siblings.map((item) => item.id),
      ["d", "b", "a"],
    )
    if (timing === "replay") {
      rendered.moveValue("b", -1)
      await settle()
      assert.deepEqual(
        api().siblings.map((item) => item.id),
        ["b", "d", "a"],
      )
    }
    gate.reject(Error("move failed"))
    await settle()
    if (timing === "dispatch") {
      rendered.moveValue("d", 1)
      await settle()
    } else await assert.rejects(settings.flush(), /dropdown changed/i)
    assert.deepEqual(platform.data, before)
    assert.deepEqual(settings.store.state, before)
    assert.equal(
      settings.actions.getAppLaunchOptionState("other-app", "b"),
      true,
    )
  })

  for (const action of [
    "setFallback",
    "setField",
    "duplicateValue",
    "requestDeleteValue",
  ]) {
    test(`${action} checks the reviewed command on ${timing} after a nested rollback`, async (t) => {
      const { api, settings, platform, events } = await editor(t, {}, [
        { id: "a", name: "Mode", valueId: "mode", fallbackValue: true },
        { id: "b", name: "Mode", valueId: "mode", on: "--original" },
      ])
      const nested = nestedEditor(t, settings, "b")
      const before = settings.persisted()
      const gate = holdNextSave(platform)
      nested.api().setField("on", "--optimistic")
      await settle()
      const menu = api()
      const field = nested.api()
      assert.equal(menu.siblings[0].on, "--optimistic")
      const select = async () => {
        if (action === "setField") field.setField("fallbackValue", true)
        else if (action === "setFallback") menu.setFallback("b", true)
        else menu[action]("b")
        await settle()
        if (action === "requestDeleteValue" && timing === "replay") {
          assert.equal(api().pendingConfirmation.name, "--optimistic")
          api().confirm()
          await settle()
        }
      }
      if (timing === "replay") {
        await select()
        const values = settings.store.state.launchOptions
        if (action === "duplicateValue") assert.equal(values.length, 3)
        else if (action === "requestDeleteValue") assert.equal(values.length, 1)
        else
          assert.equal(
            values.find((item) => item.id === "b").fallbackValue,
            true,
          )
      }
      gate.reject(Error("edit failed"))
      await settle()
      if (timing === "dispatch") await select()
      else await assert.rejects(settings.flush(), /dropdown.*changed/i)
      assert.equal(api().pendingConfirmation, null)
      assert.deepEqual(settings.store.state, before)
      assert.deepEqual(platform.data.launchOptions, before.launchOptions)
      assert.deepEqual(events, [])
    })
  }
}

test("an older menu cannot duplicate again after this editor's copy finishes", async (t) => {
  const { api, events } = await editor(t)
  const menu = api()
  api().duplicateValue("a")
  await settle()
  menu.duplicateValue("a")
  await settle()
  assert.equal(api().siblings.length, 4)
  assert.deepEqual(events, ["save"])
})

test("a value menu expires when a different sibling changes", async (t) => {
  const { api, settings, find } = await editor(t)
  const menu = api()
  settings.actions.updateLaunchOption(find("b"), "on", "--changed", false)
  await settings.flush()
  menu.duplicateValue("a")
  menu.requestDeleteValue("a")
  await settle()
  assert.equal(api().siblings.length, 3)
  assert.equal(api().pendingConfirmation, null)
})

for (const explicit of [true, false]) {
  test(`editing a duplicate preserves the ${explicit ? "global" : "implicit"} default`, async (t) => {
    const { api, settings, find } = await editor(t, {}, [
      {
        id: "a",
        on: "--first",
        valueId: "mode",
        enableGlobally: explicit,
        fallbackValue: explicit,
      },
      { id: "b", on: "--second", valueId: "mode" },
    ])
    const original = find("a")
    api().duplicateValue("a")
    await settle()
    const copy = api().siblings.find(
      (item) => item.valueName === "--first (Copy)",
    )
    assert.equal(copy.enableGlobally, false)
    assert.equal(copy.fallbackValue, false)
    nestedEditor(t, settings, copy.id).api().setField("on", "--new")
    await settle()
    assert.equal(find(copy.id).on, "--new")
    assert.deepEqual(find("a"), original)
    assert.equal(
      settings.actions.getAppLaunchOptionState("other-app", "a"),
      true,
    )
    assert.equal(
      settings.actions.getAppLaunchOptionState("other-app", copy.id),
      false,
    )
  })
}

test("single removal clears only its profile flags across apps before a stable ID is reused", async (t) => {
  const { api, settings, notifications } = await editor(t, {}, [
    { id: "a" },
    { id: "other" },
  ])
  await settings.update((draft) => {
    draft.profiles.two = profileFactory({ state: { a: false, other: false } })
  })
  api().requestDelete()
  await settle()
  api().confirm()
  await settle()
  assert.equal(notifications[0].body, "The launch option has been removed.")
  settings.actions.batchCreateLaunchOptions([
    launchOptionFactory({ id: "a", on: "--new" }),
    launchOptionFactory({ id: "other", on: "--updated" }),
  ])
  await settings.flush()
  const { profiles } = settings.persisted()
  assert.deepEqual(profiles[profileKey].state, { b: false, other: true })
  assert.deepEqual(profiles.two.state, { other: false })
  assert.equal(settings.actions.getAppLaunchOptionState(profileKey, "a"), false)
})

test("a late copy rejoins its frozen group and is removed with it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { api, settings, platform } = await editor(t, { deleteByValueId: true })
  const gate = holdNextSave(platform)
  api().duplicateValue("b")
  await settle()
  const copy = api().siblings.at(-1)
  t.mock.timers.tick(5000)
  await settle()
  assert.equal(api().siblings.length, 3)
  gate.resolve()
  await settle()
  assert.deepEqual(api().siblings.at(-1), copy)
  settings.actions.createLaunchOption(
    launchOptionFactory({ id: "unrelated", valueId: "version" }),
  )
  await settings.flush()
  api().requestDelete()
  await settle()
  assert.deepEqual(api().pendingConfirmation.ids, ["c", "b", "a", copy.id])
  api().confirm()
  await settle()
  assert.deepEqual(
    platform.data.launchOptions.map((item) => item.id),
    ["unrelated", "other"],
  )
})

for (const result of ["group", "value", "rejected", "unmounted"]) {
  test(`a timed-out deletion closes only the original editor on confirmed success (${result})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    let closed = 0
    const { api, platform, actor, settings } = await editor(
      t,
      { deleteByValueId: true, onDelete: () => closed++ },
      [{ id: "a", valueId: "mode" }],
    )
    const gate = holdNextSave(platform)
    if (result === "value") api().requestDeleteValue("a")
    else api().requestDelete()
    await settle()
    api().confirm()
    await settle()
    t.mock.timers.tick(5000)
    await settle()
    assert.equal(closed, 0)
    assert.equal(api().activeId, "a")
    if (result === "unmounted") actor.stop()
    if (result === "rejected") gate.reject(Error("failed"))
    else gate.resolve()
    await settle()
    assert.equal(
      settings.persisted().launchOptions.length,
      result === "rejected" ? 1 : 0,
    )
    assert.equal(closed, result === "group" || result === "value" ? 1 : 0)
  })
}

for (const valueName of ["First", ""]) {
  test(`removing an individual dropdown value uses its own label (${valueName || "unnamed"})`, async (t) => {
    const { api, notifications } = await editor(
      t,
      { commonOnly: false, syncCommonFields: false },
      [
        {
          id: "a",
          name: "Version",
          valueId: "version",
          valueName,
          on: "--one",
        },
      ],
    )
    api().requestDelete()
    await settle()
    assert.equal(api().pendingConfirmation.name, valueName || "--one")
    api().confirm()
    await settle()
    assert.deepEqual(notifications, [
      {
        tone: "success",
        title: "Launch option removed",
        body: (valueName || "The dropdown value") + " has been removed.",
      },
    ])
  })
}

test("deleting a one-item dropdown reports the single option name", async (t) => {
  const { api, notifications } = await editor(t, { deleteByValueId: true }, [
    { id: "a", name: "Version", valueId: "version", valueName: "First" },
  ])
  api().requestDelete()
  await settle()
  assert.equal(api().pendingConfirmation.deleteGroup, true)
  api().confirm()
  await settle()
  assert.deepEqual(notifications, [
    {
      tone: "success",
      title: "Launch option removed",
      body: "Version has been removed.",
    },
  ])
})

test("deleting the active dropdown value retargets fallback, then first remaining, then closes", async (t) => {
  let closed = 0
  const { api, find, notifications } = await editor(t, {
    onDelete: () => closed++,
  })
  api().requestDeleteValue("a")
  await settle()
  assert.equal(api().state, "confirmingDeleteValue")
  assert.equal(api().pendingConfirmation.type, "deleteValue")
  api().cancel()
  await settle()
  assert.ok(find("a"))
  api().requestDeleteValue("a")
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().activeId, "b")
  assert.equal(api().priorityInput, "")
  api().requestDeleteValue("b")
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().activeId, "c")
  assert.equal(closed, 0)
  api().requestDeleteValue("c")
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().activeId, undefined)
  assert.equal(closed, 1)
  assert.ok(find("other"))
  assert.deepEqual(
    notifications.map(({ body }) => body),
    [
      "First has been removed.",
      "The dropdown value has been removed.",
      "The dropdown value has been removed.",
    ],
  )
})

test("external removal dismisses a stale value confirmation and stopping unsubscribes", async (t) => {
  const { api, settings, actor } = await editor(t)
  api().requestDeleteValue("c")
  await settle()
  settings.actions.deleteLaunchOption("c")
  await settle()
  assert.equal(api().state, "idle")
  assert.equal(api().pendingConfirmation, null)
  actor.stop()
  settings.actions.deleteLaunchOption("a")
  await settle()
  assert.equal(api().activeId, "a")
})

test("concurrent removal cannot redirect confirmation to the replacement sibling", async (t) => {
  const { api, settings, find } = await editor(t, { deleteByValueId: true })
  api().setField("enableGlobally", true)
  await settle()
  settings.actions.deleteLaunchOption("a")
  api().confirm()
  await settle()
  assert.equal(api().activeId, "b")
  assert.equal(find("b").enableGlobally, false)
  api().requestDelete()
  await settle()
  settings.actions.deleteLaunchOption("b")
  api().confirm()
  await settle()
  assert.equal(api().activeId, "c")
  assert.equal(api().pendingConfirmation, null)
  assert.ok(find("other"))
})

test("a standalone option stays independent after joining an existing value ID", async (t) => {
  const { api, find, events } = await editor(t, { deleteByValueId: true }, [
    { id: "a" },
    { id: "b", name: "Existing", valueId: "version" },
  ])
  api().setField("id", "b")
  api().setField("priority", Infinity)
  api().setField("fallbackValue", true)
  await settle()
  assert.deepEqual(events, [])
  api().setField("valueId", "version")
  api().setField("name", "Independent")
  api().requestDelete()
  await settle()
  assert.equal(api().pendingConfirmation.deleteGroup, false)
  assert.deepEqual(api().pendingConfirmation.ids, ["a"])
  api().confirm()
  await settle()
  assert.equal(find("a"), undefined)
  assert.equal(find("b").name, "Existing")
})

test("duplicate create IDs and missing edit targets cannot overwrite another option", async (t) => {
  const { api, settings, events, notifications } = await editor(t, {
    mode: "create",
    defaultValue: { id: "a" },
  })
  api().submit()
  await settle()
  assert.equal(notifications[0].tone, "error")
  const missing = startMachine(t, launchOptionEditorMachine, connect, {
    settings,
    mode: "edit",
    launchOptionId: "gone",
  })
  missing.api().requestDelete()
  missing.api().setField("enableGlobally", true)
  await settle()
  missing.api().confirm()
  await settle()
  assert.equal(missing.api().state, "idle")
  assert.equal(missing.api().canDelete, false)
  assert.deepEqual(events, [])
})

test("individual edit saves only this option and rejects dropdown actions", async (t) => {
  const { api, find } = await editor(t, {
    commonOnly: false,
    syncCommonFields: false,
  })
  assert.equal(api().hidePerValue, false)
  api().setField("name", "One")
  api().setField("on", "--one")
  api().duplicateValue("b")
  api().requestDeleteValue("b")
  await settle()
  assert.equal(find("a").on, "--one")
  assert.equal(find("b").name, "Version")
  assert.equal(api().state, "idle")
  api().requestDelete()
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().data, undefined)
  assert.ok(find("b"))
})

test("nested edits can leave and rejoin the dropdown without admitting another group", async (t) => {
  const { api, settings, find, platform } = await editor(t, {
    deleteByValueId: true,
  })
  let updates = 0
  const { api: nested } = startMachine(t, launchOptionEditorMachine, connect, {
    settings,
    mode: "edit",
    launchOptionId: "b",
    commonOnly: false,
    syncCommonFields: false,
    onUpdate: () => updates++,
  })
  const ids = () => api().siblings.map((item) => item.id)
  nested().setField("valueId", "channel")
  await settle()
  assert.deepEqual(ids(), ["c", "a"])
  api().setField("name", "Renamed")
  await settle()
  assert.equal(find("b").name, "Version")
  nested().setField("valueId", "version")
  await settle()
  assert.deepEqual(ids(), ["c", "b", "a"])
  assert.equal(updates, 2)

  platform.saveSettings = async () => {
    throw new Error("disk full")
  }
  nested().setField("valueId", "channel")
  await settle()
  assert.deepEqual(ids(), ["c", "b", "a"])
  assert.equal(updates, 2)
})

test("nested deletion retargets the parent and closes it only after the last save succeeds", async (t) => {
  let closed = 0
  const { api, settings, platform } = await editor(
    t,
    { onDelete: () => closed++ },
    [
      { id: "a", valueId: "version" },
      { id: "b", valueId: "version" },
    ],
  )
  const open = (launchOptionId) =>
    startMachine(t, launchOptionEditorMachine, connect, {
      settings,
      mode: "edit",
      launchOptionId,
      commonOnly: false,
      syncCommonFields: false,
      onDelete: api().valueDeleted,
    }).api
  const remove = async (nested) => {
    nested().requestDelete()
    await settle()
    nested().confirm()
    await settle()
  }
  await remove(open("a"))
  assert.equal(api().activeId, "b")
  assert.equal(closed, 0)
  const last = open("b")
  const save = platform.saveSettings
  platform.saveSettings = async () => {
    throw new Error("disk full")
  }
  await remove(last)
  assert.equal(api().activeId, "b")
  assert.equal(closed, 0)
  platform.saveSettings = save
  await remove(last)
  assert.equal(api().data, undefined)
  assert.equal(closed, 1)
})

test("sparse saved options accept missing fields and confirmed global enable", async (t) => {
  const { platform, settings } = setup(t)
  platform.data.launchOptions = [
    { id: "fsr", name: "FSR", on: "PROTON_FSR4_UPGRADE=1", custom: 3 },
    { id: "empty" },
  ]
  await settings.load()
  const edit = (launchOptionId) =>
    startMachine(t, launchOptionEditorMachine, connect, {
      settings,
      mode: "edit",
      launchOptionId,
    }).api
  const fsr = edit("fsr")
  const empty = edit("empty")
  fsr().setField("off", "--off")
  fsr().setField("enableGlobally", true)
  empty().setField("name", "Legacy")
  empty().setField("on", "--on")
  await settle()
  assert.equal(fsr().pendingConfirmation.type, "globalEnable")
  assert.equal(fsr().data.enableGlobally, false)
  fsr().confirm()
  await settle()
  const [first, second] = platform.data.launchOptions
  assert.equal(first.enableGlobally, true)
  assert.equal(first.off, "--off")
  assert.equal(first.custom, 3)
  assert.equal(second.name, "Legacy")
  assert.equal(second.on, "--on")
})

test("legacy options without a group accept typed and quick-selected groups", async (t) => {
  const { platform, settings, events } = setup(t)
  platform.data.launchOptions = [
    { id: "a", name: "Old", on: "--old", off: "", enableGlobally: false },
    launchOptionFactory({ id: "b", group: "Tools" }),
  ]
  await settings.load()
  const { api } = startMachine(t, launchOptionEditorMachine, connect, {
    settings,
    mode: "edit",
    launchOptionId: "a",
  })
  assert.equal(api().data.group, "")
  api().setField("group", "Typed")
  await settle()
  assert.equal(platform.data.launchOptions[0].group, "Typed")
  api().setField(
    "group",
    api().groupOptions.find((name) => name === "Tools"),
  )
  await settle()
  assert.equal(platform.data.launchOptions[0].group, "Tools")
  assert.deepEqual(events, ["save", "save"])
})

for (const replay of [false, true]) {
  test(`a failed rejoin cannot enable another dropdown globally ${replay ? "during replay" : "before confirmation"}`, async (t) => {
    const { api, settings, platform, notifications } = await editor(t)
    const nested = startMachine(t, launchOptionEditorMachine, connect, {
      settings,
      mode: "edit",
      launchOptionId: "b",
      commonOnly: false,
      syncCommonFields: false,
    })
    nested.api().setField("valueId", "channel")
    await settle()
    const before = structuredClone(platform.data)
    assert.equal(before.profiles[profileKey].state.b, false)
    const save = platform.saveSettings
    const gate = Promise.withResolvers()
    platform.saveSettings = () => {
      platform.saveSettings = save
      return gate.promise
    }
    nested.api().setField("valueId", "version")
    await settle()
    nested.actor.stop()
    api().setField("enableGlobally", true)
    await settle()
    const dialog = api()
    assert.equal(dialog.pendingConfirmation.type, "globalEnable")
    if (replay) {
      dialog.confirm()
      await settle()
      assert.equal(api().enableGlobally, true)
    }
    gate.reject(Error("move failed"))
    await settle()
    if (!replay) {
      assert.equal(api().pendingConfirmation, null)
      dialog.confirm()
      await settle()
    } else assert.match(notifications.at(-1).body, /dropdown changed/)
    assert.equal(api().enableGlobally, false)
    assert.deepEqual(settings.store.state, before)
    assert.deepEqual(platform.data, before)
    assert.equal(
      settings.actions.getAppLaunchOptionState(profileKey, "b"),
      false,
    )
  })
}

for (const action of ["delete", "globalEnable", "deleteValue"]) {
  test(`a refreshed option with the same ID invalidates editor ${action}`, async (t) => {
    const { api, settings, platform, events } = await editor(t, {
      deleteByValueId: true,
    })
    if (action === "delete") api().requestDelete()
    else if (action === "globalEnable") api().setField("enableGlobally", true)
    else api().requestDeleteValue("a")
    await settle()
    const dialog = api()
    assert.equal(dialog.pendingConfirmation.type, action)
    platform.data.launchOptions[0].on = "--restored"
    await settings.load()
    await settle()
    assert.equal(api().pendingConfirmation, null)
    dialog.confirm()
    await settle()
    assert.equal(api().data.on, "--restored")
    assert.deepEqual(events, [])
  })
}

test("a confirmed deletion that reached disk despite a durability error closes the empty editor", async (t) => {
  let closed = 0
  const { api, platform, notifications } = await editor(
    t,
    { onDelete: () => closed++ },
    [{ id: "a" }],
  )
  const save = platform.saveSettings.bind(platform)
  platform.saveSettings = async (data) => {
    await save(data)
    throw Error("fsync failed")
  }
  api().requestDelete()
  await settle()
  api().confirm()
  await settle()
  assert.deepEqual(platform.data.launchOptions, [])
  assert.equal(closed, 1)
  assert.deepEqual(
    notifications.map(({ tone }) => tone),
    ["error"],
  )
  assert.match(notifications[0].body, /fsync failed/)
})

for (const field of ["enableGlobally", "valueId"]) {
  test(`a failed ${field} edit invalidates a queued single-value duplicate`, async (t) => {
    const { api, platform, settings, notifications } = await editor(t, {}, [
      {
        id: "a",
        valueId: "mode",
        fallbackValue: true,
        enableGlobally: field === "valueId",
      },
      { id: "b", valueId: "mode" },
    ])
    const original = settings.persisted()
    const gate = Promise.withResolvers()
    const save = platform.saveSettings
    platform.saveSettings = () => gate.promise
    if (field === "enableGlobally") {
      api().setField(field, true)
      await settle()
      api().confirm()
    } else api().setField(field, "new-mode")
    await settle()
    api().duplicateValue("a")
    await settle()
    const copy = api().siblings.at(-1)
    assert.equal(copy.enableGlobally, false)
    assert.equal(copy.fallbackValue, false)
    assert.equal(api().data.enableGlobally, true)
    assert.equal(copy.valueId, field === "valueId" ? "new-mode" : "mode")
    assert.equal(api().syncedLaunchOptionIds.length, 3)
    // A nested editor can still open on the optimistic copy.
    const reopened = startMachine(t, launchOptionEditorMachine, connect, {
      mode: "edit",
      settings,
      launchOptionId: copy.id,
    })
    platform.saveSettings = save
    gate.reject(Error("edit failed"))
    await assert.rejects(settings.flush(), /dropdown changed/i)
    await settle()
    assert.deepEqual(settings.persisted(), original)
    assert.deepEqual(settings.store.state, original)
    assert.deepEqual(platform.data.launchOptions, original.launchOptions)
    assert.deepEqual(api().syncedLaunchOptionIds, ["a", "b"])
    assert.equal(api().activeId, "a")
    assert.equal(reopened.api().activeId, "a")
    assert.equal(notifications.at(-1).tone, "error")
    api().requestDeleteValue("a")
    await settle()
    api().confirm()
    await settle()
    assert.equal(api().activeId, "b")
  })
}

test("rejecting an optimistic duplicate cannot retarget its editor to the missing copy", async (t) => {
  const { api, settings, platform, actor } = await editor(t)
  const gate = Promise.withResolvers()
  const save = platform.saveSettings
  platform.saveSettings = () => {
    platform.saveSettings = save
    return gate.promise
  }
  api().duplicateValue("b")
  await settle()
  const id = api().siblings.at(-1).id
  assert.equal(api().siblings.find((item) => item.fallbackValue).id, "b")
  assert.notEqual(id, "b")
  actor.stop()
  let closed = 0
  const edit = startMachine(t, launchOptionEditorMachine, connect, {
    mode: "edit",
    settings,
    launchOptionId: id,
    deleteByValueId: true,
    onDelete: () => closed++,
  }).api
  edit().requestDeleteValue(id)
  await settle()
  edit().confirm()
  await settle()
  assert.ok(edit().data)
  gate.reject(Error("duplicate failed"))
  await settle()
  assert.equal(closed, 0)
  assert.ok(edit().data)
  assert.notEqual(edit().activeId, id)
  assert.deepEqual(
    edit().siblings.map((option) => option.id),
    ["c", "b", "a"],
  )
  edit().setField("name", "Recovered")
  await settle()
  assert.equal(platform.data.launchOptions[0].name, "Recovered")
})

for (const [target, replay] of [
  ["group", false],
  ["group", true],
  ["value", true],
]) {
  test(`a failed rejoin invalidates ${target} deletion ${replay ? "during replay" : "before confirmation"}`, async (t) => {
    let closed = 0
    const { api, settings, platform, notifications, find } = await editor(t, {
      deleteByValueId: true,
      onDelete: () => closed++,
    })
    const move = (valueId) =>
      settings.actions.updateLaunchOption(find("b"), "valueId", valueId, false)
    move("channel")
    await settings.flush()
    const before = structuredClone(platform.data)
    const gate = Promise.withResolvers()
    const save = platform.saveSettings
    platform.saveSettings = () => gate.promise
    move("version")
    if (target === "group") api().requestDelete()
    else api().requestDeleteValue("b")
    await settle()
    const dialog = api()
    assert.equal(dialog.pendingConfirmation.valueId, "version")
    if (replay) {
      dialog.confirm()
      await settle()
      assert.equal(find("b"), undefined)
    }
    platform.saveSettings = save
    gate.reject(Error("move failed"))
    await settle()
    assert.equal(api().pendingConfirmation, null)
    if (!replay) {
      dialog.confirm()
      await settle()
    } else {
      assert.equal(notifications.at(-1).tone, "error")
    }
    assert.equal(closed, 0)
    assert.equal(api().activeId, "a")
    assert.deepEqual(settings.store.state, before)
    assert.deepEqual(platform.data, before)
  })
}

for (const failLast of [true, false]) {
  test(`overlapping deletes wait for the last save to ${failLast ? "fail" : "succeed"}`, async (t) => {
    let closed = 0
    const { api, platform, settings } = await editor(
      t,
      { onDelete: () => closed++ },
      [
        { id: "a", valueId: "version" },
        { id: "b", valueId: "version" },
      ],
    )
    const first = Promise.withResolvers()
    const last = Promise.withResolvers()
    const gates = [first, last]
    const save = platform.saveSettings.bind(platform)
    platform.saveSettings = async (data) => {
      await gates.shift().promise
      await save(data)
    }
    for (const id of ["a", "b"]) {
      api().requestDeleteValue(id)
      await settle()
      api().confirm()
      await settle()
    }
    assert.equal(api().data, undefined)
    first.resolve()
    await settle()
    assert.equal(closed, 0)
    if (failLast) last.reject(Error("last failed"))
    else last.resolve()
    await settle()
    assert.equal(closed, failLast ? 0 : 1)
    assert.equal(api().activeId, failLast ? "b" : undefined)
    assert.equal(settings.persisted().launchOptions.length, failLast ? 1 : 0)
  })
}

test("a failed non-active delete restores the editor when the active deletion succeeds", async (t) => {
  let closed = 0
  const { api, platform } = await editor(t, { onDelete: () => closed++ }, [
    { id: "a", valueId: "version" },
    { id: "b", valueId: "version" },
  ])
  const gate = Promise.withResolvers()
  const save = platform.saveSettings
  platform.saveSettings = () => gate.promise
  for (const id of ["b", "a"]) {
    api().requestDeleteValue(id)
    await settle()
    api().confirm()
    await settle()
  }
  platform.saveSettings = save
  gate.reject(Error("first failed"))
  await settle()
  assert.equal(closed, 0)
  assert.equal(api().activeId, "b")
  assert.deepEqual(
    platform.data.launchOptions.map((item) => item.id),
    ["b"],
  )
})

test("failed create keeps the draft for retry, failed live writes roll back and notify", async (t) => {
  const { api, settings, platform, notifications } = await editor(t, {
    mode: "create",
  })
  const save = platform.saveSettings
  platform.saveSettings = async () => {
    throw new Error("disk full")
  }
  api().setField("name", "Retry")
  api().submit()
  await settle()
  assert.equal(api().data.name, "Retry")
  assert.equal(api().submitting, false)
  assert.equal(notifications[0].tone, "error")
  assert.equal(notifications[0].body, "disk full")
  const edit = startMachine(t, launchOptionEditorMachine, connect, {
    settings,
    mode: "edit",
    launchOptionId: "a",
    onNotify: (n) => notifications.push(n),
  })
  edit.api().setField("name", "Unsaved")
  await settle()
  assert.equal(edit.api().data.name, "Version")
  edit.api().requestDeleteValue("a")
  await settle()
  edit.api().confirm()
  await settle()
  assert.equal(edit.api().activeId, "a")
  assert.deepEqual(
    notifications.map((n) => n.tone),
    ["error", "error", "error"],
  )
  platform.saveSettings = save
  api().submit()
  await settle()
  assert.equal(settings.persisted().launchOptions[0].name, "Retry")
  assert.equal(notifications.at(-1).tone, "success")
})

for (const individual of [false, true]) {
  test(`a ${individual ? "single value" : "whole dropdown"} moving to an existing global keeps the destination winner`, async (t) => {
    const { api, settings, find, platform, notifications } = await editor(
      t,
      {
        commonOnly: !individual,
        syncCommonFields: !individual,
      },
      [
        { id: "a", valueId: "source", enableGlobally: true },
        { id: "b", valueId: "source" },
        { id: "other", valueId: "dest", enableGlobally: true },
      ],
    )
    const before = structuredClone(platform.data.profiles)
    api().setField("valueId", "dest")
    await settle()
    assert.equal(find("a").enableGlobally, false)
    assert.equal(find("b").valueId, individual ? "source" : "dest")
    assert.equal(find("other").enableGlobally, true)
    assert.deepEqual(platform.data.profiles, before)
    assert.equal(
      settings.actions.getAppLaunchOptionState("fresh", "other"),
      true,
    )
    api().setField("enableGlobally", true)
    await settle()
    api().confirm()
    await settle()
    assert.match(notifications.at(-1).body, /Reopen/)
    assert.equal(find("a").enableGlobally, false)
    assert.equal(find("other").enableGlobally, true)
    assert.deepEqual(platform.data.profiles, before)
  })
}

test("individual global enable selects the edited value even with another fallback", async (t) => {
  const { api, find, platform } = await editor(t, {
    commonOnly: false,
    syncCommonFields: false,
  })
  api().setField("enableGlobally", true)
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().enableGlobally, true)
  assert.equal(find("a").enableGlobally, true)
  assert.equal(find("b").enableGlobally, false)
  assert.equal(find("b").fallbackValue, true)
  assert.deepEqual(platform.data.profiles[profileKey].state, { other: true })
})

for (const when of ["pre-enabled", "before Value ID", "after Value ID"]) {
  test(`global creation (${when}) reviews the final dropdown and persists one winner`, async (t) => {
    const { api, settings, platform, events, find } = await editor(
      t,
      {
        mode: "create",
        defaultValue: { id: "ultra", enableGlobally: when === "pre-enabled" },
      },
      [
        { id: "a", valueId: "quality" },
        { id: "b", valueId: "quality", enableGlobally: true },
        { id: "other", valueId: "channel", enableGlobally: true },
      ],
    )
    if (when === "before Value ID") {
      api().setField("enableGlobally", true)
      await settle()
      api().confirm()
      await settle()
    }
    api().setField("valueId", "quality")
    await settle()
    const request = () =>
      when === "after Value ID"
        ? api().setField("enableGlobally", true)
        : api().submit()
    request()
    await settle()
    assert.equal(api().pendingConfirmation.createValueId, "quality")
    api().cancel()
    await settle()
    assert.deepEqual(events, [])
    assert.equal(find("b").enableGlobally, true)
    assert.equal(platform.data.profiles[profileKey].state.a, true)
    request()
    await settle()
    api().confirm()
    await settle()
    if (when === "after Value ID") {
      assert.deepEqual(events, [])
      api().submit()
      await settle()
    }
    assert.deepEqual(events, ["save"])
    assert.equal(find("ultra").enableGlobally, true)
    assert.equal(find("b").enableGlobally, false)
    assert.equal(find("other").enableGlobally, true)
    assert.deepEqual(platform.data.profiles[profileKey].state, { other: true })
    const group = () =>
      settings.store.state.launchOptions.filter(
        (item) => item.valueId === "quality",
      )
    settings.actions.swapLaunchOptions("ultra", "b", group())
    await settings.flush()
    await settings.load()
    assert.deepEqual(
      group()
        .filter((item) => item.enableGlobally)
        .map((item) => item.id),
      ["ultra"],
    )
    assert.equal(
      settings.actions.getAppLaunchOptionState(profileKey, "ultra"),
      true,
    )
  })
}

for (const replay of [false, true]) {
  test(`a stale global create review cannot clear restored choices ${replay ? "on replay" : "before confirmation"}`, async (t) => {
    const { api, settings, platform, notifications } = await editor(t, {
      mode: "create",
      defaultValue: {
        id: "new-value",
        valueId: "version",
        enableGlobally: true,
      },
    })
    const before = settings.persisted()
    const gate = holdNextSave(platform)
    settings.actions.deleteLaunchOption("b")
    await settle()
    api().submit()
    await settle()
    const review = api()
    assert.equal(review.pendingConfirmation.createValueId, "version")
    if (replay) {
      review.confirm()
      await settle()
      assert.equal(api().submitting, true)
    }
    gate.reject(Error("delete failed"))
    await settle()
    if (!replay) {
      assert.equal(api().pendingConfirmation, null)
      review.confirm()
      await settle()
    } else assert.match(notifications.at(-1).body, /dropdown changed/i)
    assert.equal(api().data.id, "new-value")
    assert.deepEqual(settings.store.state, before)
    assert.deepEqual(platform.data.profiles, before.profiles)
    assert.deepEqual(platform.data.launchOptions, before.launchOptions)
  })
}

const splitOptions = [
  { id: "a", valueId: "quality", on: "--a" },
  { id: "b", valueId: "quality", on: "--b", enableGlobally: true },
]

for (const write of ["auto-apply", "another app", "same app"]) {
  test(`a shared rename survives an unrelated profile write (${write})`, async (t) => {
    const { api, settings, sync, find, notifications } = await editor(t, {}, [
      ...splitOptions,
      { id: "x", on: "--x" },
    ])
    const { actions } = settings
    actions.setAppLaunchOptionState("off", "a", false)
    await settings.flush()
    api().setField("valueId", "")
    await settle()
    assert.deepEqual(settings.store.state.profiles.off.state, {
      a: false,
      b: false,
    })
    const key = write === "same app" ? "off" : "another"
    if (write === "auto-apply") await sync.autoApplyIfEligible(appId)
    else actions.setAppLaunchOptionState(key, "x", true)
    await settings.flush()
    api().setField("valueId", "n")
    api().setField("valueId", "new")
    api().blurValueId()
    await settle()
    await settings.flush()
    await settings.load()
    assert.equal(find("a").valueId, "new")
    assert.equal(find("b").valueId, "new")
    assert.equal(actions.getAppLaunchOptionState("fresh", "a"), false)
    assert.equal(actions.getAppLaunchOptionState("fresh", "b"), true)
    assert.deepEqual(
      settings.store.state.profiles.off.state,
      write === "same app" ? { a: false, x: true } : { a: false },
    )
    if (write === "auto-apply")
      assert.equal(actions.getAppOriginalLaunchOptions(profileKey), "--custom")
    else assert.equal(actions.getAppLaunchOptionState(key, "x"), true)
    assert.deepEqual(notifications, [])
  })
}

test("a conflicting profile choice interrupts a shared rename", async (t) => {
  const { api, settings, notifications } = await editor(t, {}, splitOptions)
  api().setField("valueId", "")
  await settle()
  settings.actions.setAppLaunchOptionState("another", "b", false)
  await settings.flush()
  const before = settings.persisted()
  api().setField("valueId", "new")
  await settle()
  assert.match(notifications.at(-1)?.body ?? "", /dropdown changed/i)
  await settings.load()
  assert.deepEqual(settings.store.state, before)
})

for (const method of ["edit", "import"]) {
  for (const split of [false, true]) {
    for (const global of [true, false]) {
      test(`${method} keeps destination choices on a ${split ? "two-step" : "direct"} move (${global ? "global" : "implicit"})`, async (t) => {
        const { settings, find } = await editor(t, {}, [
          ...splitOptions,
          { id: "c", valueId: "dest", enableGlobally: global },
          { id: "d", valueId: "dest" },
        ])
        const { actions } = settings
        for (const key of ["inherited", "explicit", "disabled"])
          actions.setAppLaunchOptionState(key, "b", false)
        actions.setAppLaunchOptionState("explicit", "d", true)
        actions.setAppLaunchOptionState("disabled", "c", false)
        await settings.flush()
        const child = nestedEditor(t, settings, "b")
        async function move(valueId) {
          if (method === "edit") {
            child.api().setField("valueId", valueId)
            child.api().blurValueId()
          } else {
            const review = startMachine(t, recipeImportMachine, connectRecipe, {
              settings,
              initialRecipe: [{ id: "b", valueId, on: "--b" }],
            })
            review.api().submit()
          }
          await settle()
          await settings.flush()
          await settings.load()
        }
        if (split) {
          await move("")
          assert.deepEqual(settings.store.state.profiles.inherited.state, {
            a: false,
            b: false,
          })
        }
        await move("dest")
        assert.equal(find("b").valueId, "dest")
        assert.equal(actions.getAppLaunchOptionState("inherited", "c"), true)
        assert.equal(actions.getAppLaunchOptionState("explicit", "d"), true)
        assert.equal(actions.getAppLaunchOptionState("disabled", "c"), false)
        for (const key of ["inherited", "explicit", "disabled"]) {
          assert.equal(actions.getAppLaunchOptionState(key, "a"), false)
          assert.equal(actions.getAppLaunchOptionState(key, "b"), false)
          if (global)
            assert.equal(settings.store.state.profiles[key].state.b, undefined)
        }
        if (!global) {
          await move("")
          assert.equal(actions.getAppLaunchOptionState("explicit", "b"), false)
          assert.equal(actions.getAppLaunchOptionState("explicit", "d"), true)
        }
      })
    }
  }
}

for (const nested of [false, true]) {
  test(`global confirmation after a ${nested ? "nested" : "direct"} split affects only the approved toggle`, async (t) => {
    const { api, settings, platform, find } = await editor(
      t,
      { deleteByValueId: true },
      splitOptions,
    )
    const { actions } = settings
    actions.setAppLaunchOptionState("selected", "b", true)
    await settings.flush()
    if (nested) {
      const child = nestedEditor(t, settings, "b")
      child.api().setField("valueId", "")
      await settle()
      child.actor.stop()
    }
    api().setField("valueId", "")
    api().blurValueId()
    await settle()
    actions.setAppLaunchOptionState("off", "b", false)
    await settings.flush()
    const gate = holdNextSave(platform)
    actions.setAppLaunchOptionState("rejected", "b", false)
    await settle()
    api().setField("enableGlobally", true)
    await settle()
    assert.equal(api().pendingConfirmation.id, "a")
    api().confirm()
    await settle()
    assert.equal(find("a").enableGlobally, true)
    gate.reject(Error("unrelated write failed"))
    await settle()
    await settings.flush()
    await settings.load()
    assert.equal(find("a").enableGlobally, true)
    assert.equal(find("b").enableGlobally, true)
    assert.deepEqual(platform.data.profiles.selected.state, { b: true })
    assert.deepEqual(platform.data.profiles.off.state, { b: false })
    assert.deepEqual(platform.data.profiles[profileKey].state, {
      b: false,
      other: true,
    })
    assert.equal(actions.getAppLaunchOptionState("rejected", "b"), true)
    api().setField("enableGlobally", false)
    await settle()
    assert.equal(find("a").enableGlobally, false)
    assert.equal(find("b").enableGlobally, true)
    assert.deepEqual(platform.data.profiles.off.state, { b: false })
    assert.equal(api().deleteGroup, false)
    assert.deepEqual(
      api().siblings.map((item) => item.id),
      ["a"],
    )
    api().requestDelete()
    await settle()
    assert.deepEqual(api().pendingConfirmation.ids, ["a"])
    api().confirm()
    await settle()
    assert.equal(find("a"), undefined)
    assert.equal(find("b").enableGlobally, true)
    assert.deepEqual(platform.data.profiles.selected.state, { b: true })
  })
}

test("standalone confirmation cannot clear a dropdown restored by a failed split", async (t) => {
  const { api, settings, platform } = await editor(t, {}, splitOptions)
  const original = settings.persisted()
  const gate = holdNextSave(platform)
  api().setField("valueId", "")
  await settle()
  api().setField("enableGlobally", true)
  await settle()
  api().confirm()
  await settle()
  gate.reject(Error("split failed"))
  await assert.rejects(settings.flush(), /dropdown changed/i)
  await settle()
  assert.deepEqual(settings.persisted(), original)
  assert.deepEqual(settings.store.state, original)
})

test("correcting Quick select keeps the destination FPS choice after reload", async (t) => {
  const { api, settings, find } = await editor(t, {}, [
    { id: "a", on: "--fps=30", enableGlobally: true },
    { id: "default", valueId: "quality", fallbackValue: true },
    { id: "60", valueId: "fps", on: "--fps=60", enableGlobally: true },
    { id: "90", valueId: "fps", on: "--fps=90" },
  ])
  const { actions } = settings
  for (const app of ["inherited", "explicit", "disabled"])
    actions.setAppLaunchOptionState(app, "a", false)
  actions.setAppLaunchOptionState("explicit", "90", true)
  actions.setAppLaunchOptionState("disabled", "60", false)
  await settings.flush()

  for (const valueId of ["quality", "fps"]) {
    api().setField("valueId", valueId)
    api().blurValueId()
    await settle()
    await settings.flush()
    assert.equal(find("a").valueId, valueId)
  }
  await settings.load()
  assert.equal(actions.getAppLaunchOptionState("inherited", "60"), true)
  assert.equal(actions.getAppLaunchOptionState("explicit", "90"), true)
  assert.equal(actions.getAppLaunchOptionState("disabled", "60"), false)
  for (const app of ["inherited", "explicit", "disabled"]) {
    assert.equal(actions.getAppLaunchOptionState(app, "default"), true)
    assert.equal(actions.getAppLaunchOptionState(app, "a"), false)
  }
})

for (const marker of ["global", "sibling", "round trip"]) {
  test(`detaching a global preserves opt-outs (${marker})`, async (t) => {
    const a = {
      id: "a",
      on: "--a",
      enableGlobally: true,
      valueId: marker === "round trip" ? "" : "quality",
    }
    const b = { id: "b", valueId: "quality", on: "--b" }
    const { settings, platform } = await editor(
      t,
      {},
      marker === "sibling" ? [b, a] : [a, b],
    )
    const { actions } = settings
    actions.setAppLaunchOptionState("off", "a", false)
    await settings.flush()
    assert.deepEqual(
      platform.data.profiles.off.state,
      marker === "sibling" ? { b: false } : { a: false },
    )
    const child = nestedEditor(t, settings, "a")
    if (marker === "round trip") {
      child.api().setField("valueId", "quality")
      child.api().blurValueId()
      await settle()
      // Only the standalone toggle was off. The existing implicit choice
      // must stay active both during the merge and after detaching again.
      assert.equal(actions.getAppLaunchOptionState("off", "b"), true)
    }
    child.api().setField("valueId", "")
    child.api().blurValueId()
    await settle()
    await settings.load()
    assert.deepEqual(platform.data.profiles.off.state, {
      a: false,
      b: marker === "round trip",
    })
    assert.equal(actions.getAppLaunchOptionState("off", "a"), false)
    assert.equal(
      actions.getAppLaunchOptionState("off", "b"),
      marker === "round trip",
    )
    assert.deepEqual(actions.getAppActiveGlobalLaunchOptions("off"), [])
    assert.equal(actions.getAppLaunchOptionState("fresh", "a"), true)
  })
}

const renameOptions = [
  { id: "a", valueId: "fsr2", on: "--a", enableGlobally: true },
  { id: "c", valueId: "fsr2", on: "--c", fallbackValue: true },
  {
    id: "b",
    valueId: "fsr",
    on: "--b",
    enableGlobally: true,
    fallbackValue: true,
  },
]

for (const intermediate of ["fsr", ""]) {
  test(`typing through a detached sibling's ID "${intermediate}" keeps the original participants`, async (t) => {
    const { api, find, settings, notifications } = await editor(t, {}, [
      ...renameOptions.slice(0, 2),
      { id: "b", valueId: "fsr2", on: "--b" },
    ])
    const child = nestedEditor(t, settings, "b")
    child.api().setField("valueId", intermediate)
    child.api().blurValueId()
    await settle()
    child.api().setField("enableGlobally", true)
    await settle()
    child.api().confirm()
    await settle()
    child.actor.stop()
    settings.actions.setAppLaunchOptionState("off", "a", false)
    await settings.flush()
    api().setField("valueId", intermediate)
    await settle()
    api().setField("valueId", "fsr3")
    api().blurValueId()
    await settle()
    await settings.flush()
    await settings.load()
    assert.equal(find("a").valueId, "fsr3")
    assert.equal(find("c").valueId, "fsr3")
    assert.equal(find("b").valueId, intermediate)
    assert.equal(find("b").enableGlobally, true)
    assert.equal(find("a").enableGlobally, true)
    assert.equal(find("c").fallbackValue, true)
    assert.deepEqual(settings.store.state.profiles.off.state, { a: false })
    assert.deepEqual(notifications, [])
  })
}

for (const failed of ["toggle", "name", "sibling name"]) {
  test(`a queued rename replays without resurrecting a failed ${failed} edit`, async (t) => {
    const { api, settings, platform, find } = await editor(t, {}, [
      ...renameOptions,
      { id: "x", name: "Original" },
    ])
    const before = settings.persisted()
    const gate = holdNextSave(platform)
    if (failed === "toggle")
      settings.actions.setAppLaunchOptionState("other-game", "x", true)
    else if (failed === "name")
      settings.actions.updateLaunchOption(find("x"), "name", "Rejected")
    else api().setField("name", "Rejected")
    await settle()
    api().setField("valueId", "fsr")
    await settle()
    api().setField("valueId", "fsr3")
    api().blurValueId()
    await settle()
    gate.reject(Error("unrelated write failed"))
    await settle()
    await settings.flush()
    await settings.load()
    assert.deepEqual(platform.data.profiles, before.profiles)
    assert.deepEqual(
      platform.data.launchOptions,
      before.launchOptions.map((item) =>
        item.valueId === "fsr2" ? { ...item, valueId: "fsr3" } : item,
      ),
    )
  })
}

test("typing after a rollback can merge into the corrected destination", async (t) => {
  const { api, settings, platform, find } = await editor(t, {}, renameOptions)
  const gate = holdNextSave(platform)
  settings.actions.updateLaunchOption(find("b"), "on", "--rejected", false)
  await settle()
  api().setField("valueId", "fs")
  await settle()
  gate.reject(Error("command failed"))
  await settle()
  await settings.flush()
  assert.equal(find("a").valueId, "fs")
  assert.equal(find("b").on, "--b")
  api().setField("valueId", "fsr")
  await settle()
  await settings.flush()
  assert.equal(find("a").valueId, "fsr")
  assert.equal(find("a").enableGlobally, false)
  assert.equal(find("b").on, "--b")
})

for (const failed of [
  "source command",
  "source membership",
  "destination choice",
]) {
  test(`a rename rejects replay after a failed ${failed} edit`, async (t) => {
    const { api, settings, platform, find } = await editor(t, {}, renameOptions)
    const before = settings.persisted()
    const gate = holdNextSave(platform)
    if (failed === "source command")
      settings.actions.updateLaunchOption(find("c"), "on", "--edited", false)
    else if (failed === "source membership")
      settings.actions.updateLaunchOption(find("c"), "valueId", "other", false)
    else settings.actions.setAppLaunchOptionState("off", "b", false)
    await settle()
    api().setField("valueId", "fsr")
    await settle()
    gate.reject(Error("dependent edit failed"))
    await assert.rejects(settings.flush(), /dropdown changed/i)
    await settle()
    assert.deepEqual(settings.persisted(), before)
    assert.deepEqual(settings.store.state, before)
  })
}

for (const path of ["typed", "pasted", "rollback"]) {
  test(`a ${path} rename preserves both dropdown defaults after reload`, async (t) => {
    const { api, settings, platform, notifications, find } = await editor(
      t,
      {},
      renameOptions,
    )
    settings.actions.setAppLaunchOptionState("off", "c", false)
    await settings.flush()
    const gate = path === "rollback" ? holdNextSave(platform) : null
    const field = api()
    if (path !== "pasted") {
      field.setField("valueId", "fsr")
      await settle()
      assert.equal(find("a").enableGlobally, false)
      assert.equal(find("b").enableGlobally, true)
      assert.equal(settings.actions.getAppLaunchOptionState("off", "b"), true)
    }
    field.setField("valueId", "fsr3")
    field.blurValueId()
    await settle()
    if (gate) {
      gate.reject(Error("failure during rename"))
      await settle()
      assert.match(notifications.at(-1).body, /failure during rename/)
    }
    await settings.flush()
    await settings.load()
    assert.equal(find("a").valueId, "fsr3")
    assert.equal(find("c").valueId, "fsr3")
    assert.equal(find("b").valueId, "fsr")
    assert.equal(find("c").fallbackValue, true)
    assert.equal(find("b").fallbackValue, true)
    assert.deepEqual(
      settings.actions
        .getAppActiveGlobalLaunchOptions("fresh")
        .map((item) => item.on),
      ["--a", "--b"],
    )
    assert.deepEqual(
      settings.actions.getAppActiveLocalLaunchOptions("fresh"),
      [],
    )
    assert.deepEqual(platform.data.profiles.off.state, { a: false })
    assert.equal(settings.actions.getAppLaunchOptionState("off", "b"), true)
  })
}

for (const boundary of ["blur", "external edit"]) {
  test(`a completed merge isn't undone by a later rename after ${boundary}`, async (t) => {
    const { api, settings, find } = await editor(t, {}, renameOptions)
    api().setField("valueId", "fsr")
    await settle()
    if (boundary === "blur") api().blurValueId()
    else
      settings.actions.updateLaunchOption(find("b"), "name", "External", false)
    await settle()
    api().setField("valueId", "fsr3")
    await settle()
    assert.equal(find("a").enableGlobally, false)
    assert.equal(find("b").enableGlobally, true)
    if (boundary === "external edit") assert.equal(find("b").name, "External")
  })
}

test("moving the Off marker retains the old opt-out and the destination selection on retry", async (t) => {
  const { settings, platform } = await editor(t, {}, [
    { id: "a", valueId: "quality" },
    { id: "b", valueId: "quality" },
    { id: "c", valueId: "other" },
  ])
  const { actions } = settings
  actions.setAppLaunchOptionState("off", "b", false)
  actions.setAppLaunchOptionState("selected", "b", true)
  await settings.flush()
  assert.deepEqual(platform.data.profiles.off.state, { a: false })
  const nested = nestedEditor(t, settings, "a")
  const gate = holdNextSave(platform)
  nested.api().setField("valueId", "other")
  await settle()
  assert.equal(actions.getAppLaunchOptionState("off", "c"), true)
  assert.equal(actions.getAppLaunchOptionState("off", "b"), false)
  gate.reject(Error("move failed"))
  await settle()
  assert.deepEqual(settings.store.state.profiles.off.state, { a: false })
  assert.equal(nested.api().data.valueId, "quality")
  nested.api().setField("valueId", "other")
  await settle()
  await settings.load()
  assert.equal(actions.getAppLaunchOptionState("off", "c"), true)
  assert.equal(actions.getAppLaunchOptionState("off", "b"), false)
  assert.equal(actions.getAppLaunchOptionState("off", "a"), false)
  assert.deepEqual(platform.data.profiles.selected.state, { b: true })
  assert.equal(actions.getAppLaunchOptionState("fresh", "b"), true)
})

test("a failed merge restores both globals before a successful retry and reload", async (t) => {
  const { platform, api, settings, find } = await editor(t, {}, [
    { id: "b", valueId: "dest", enableGlobally: true },
    { id: "a", valueId: "source", enableGlobally: true },
  ])
  const gate = holdNextSave(platform)
  api().setField("valueId", "dest")
  await settle()
  assert.equal(find("a").enableGlobally, false)
  gate.reject(Error("disk full"))
  await settle()
  assert.equal(find("a").enableGlobally, true)
  assert.equal(find("a").valueId, "source")
  assert.equal(find("b").enableGlobally, true)
  api().setField("valueId", "dest")
  await settle()
  await settings.load()
  assert.equal(find("a").enableGlobally, false)
  assert.equal(find("a").valueId, "dest")
  assert.equal(find("b").enableGlobally, true)
})

test("a create approval for one dropdown cannot authorize another", async (t) => {
  const { api, platform, events, find } = await editor(t, {
    mode: "create",
    defaultValue: { id: "new-value", valueId: "version" },
  })
  api().setField("enableGlobally", true)
  await settle()
  assert.equal(api().pendingConfirmation.createValueId, "version")
  api().confirm()
  await settle()
  api().setField("valueId", "channel")
  api().submit()
  await settle()
  assert.deepEqual(events, [])
  assert.equal(api().pendingConfirmation.createValueId, "channel")
  api().confirm()
  await settle()
  assert.equal(find("new-value").enableGlobally, true)
  assert.deepEqual(platform.data.profiles[profileKey].state, {
    a: true,
    b: false,
  })
})

test("global creation with no visible siblings cannot overwrite a restored dropdown", async (t) => {
  const { api, settings, platform, notifications } = await editor(t, {
    mode: "create",
    defaultValue: { id: "new-value", valueId: "channel", enableGlobally: true },
  })
  const before = settings.persisted()
  const gate = holdNextSave(platform)
  settings.actions.deleteLaunchOption("other")
  await settle()
  api().submit()
  await settle()
  assert.equal(api().submitting, true)
  gate.reject(Error("delete failed"))
  await settle()
  assert.match(notifications.at(-1).body, /dropdown changed/i)
  assert.deepEqual(settings.store.state, before)
  assert.equal(api().data.id, "new-value")
})
