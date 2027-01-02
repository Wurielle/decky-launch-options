import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import {
  applyProfileLaunchOptions,
  createLaunchOptionsLifecycle,
  restoreAppLaunchOptions,
} from "../src/adapters/decky/steam.ts"

import {
  appLaunchOptionsMachine,
  connect,
} from "launch-options-core/machines/app-launch-options"
import {
  launchOptionEditorMachine,
  connect as connectEditor,
} from "launch-options-core/machines/launch-option-editor"
import { launchOptionFactory } from "launch-options-core/shared"
import { appId, profileKey, setup } from "launch-options-core/testing/core"
import { settle, startMachine } from "launch-options-core/testing/machine"

async function appMachine(t, options = [], configure = () => {}) {
  const fixture = setup(t)
  fixture.platform.data.launchOptions = options.map((option) =>
    launchOptionFactory({ name: option.id, on: "--" + option.id, ...option }),
  )
  configure(fixture)
  await fixture.settings.load()
  const notifications = []
  const machine = startMachine(t, appLaunchOptionsMachine, connect, {
    ...fixture,
    appId,
    onNotify: (notification) => notifications.push(notification),
  })
  assert.equal(machine.api().state, "loading")
  await settle()
  return { ...machine, ...fixture, notifications }
}

test("an old option dialog cannot authorize a purge of all backups", async (t) => {
  const { api, platform, send } = await appMachine(t, [{ id: "one" }])
  platform.backups = [{ key: profileKey }]
  api().requestDeleteOption("one")
  await settle()
  const stale = api()
  stale.cancel()
  api().requestDeleteAllBackups()
  await settle()
  stale.confirm()
  stale.cancel()
  await send({ type: "CONFIRM" })
  assert.equal(platform.backups.length, 1)
  assert.equal(api().pendingConfirmation.type, "deleteAllBackups")
  api().confirm()
  await settle()
  assert.deepEqual(platform.backups, [])
})

test("app machine waits for settings and keeps the latest matching store snapshot", async (t) => {
  const fixture = setup(t)
  const gate = Promise.withResolvers()
  fixture.platform.loadSettings = () => gate.promise
  const { api } = startMachine(t, appLaunchOptionsMachine, connect, {
    ...fixture,
    appId,
  })
  fixture.store.emit({ autoManageScopeId: "other" })
  fixture.store.emit({ appId: "stranger" })
  fixture.store.emit({ profileKey: "stranger" })
  await settle()
  assert.equal(api().state, "loading")
  gate.resolve({})
  await settle()
  assert.equal(api().state, "ready")
  assert.equal(api().scopeLabel, "Other")
  api().setOriginalLaunchOptions("loaded")
  await settle()
  assert.equal(api().originalLaunchOptions, "loaded")
})

test("settings and backups stay available without a Steam response", async (t) => {
  const fixture = setup(t)
  let publish
  fixture.store.subscribeApp = (_, callback) => {
    publish = callback
    return () => {}
  }
  const { api } = startMachine(t, appLaunchOptionsMachine, connect, {
    ...fixture,
    appId,
  })
  await settle()
  assert.equal(api().snapshot, null)
  assert.equal(api().state, "ready")
  assert.equal(api().profileKey, profileKey)
  api().selectTab("__advanced")
  api().setDisableAutoManage(true)
  api().setOriginalLaunchOptions("--saved")
  await settle()
  assert.equal(api().activeTab, "__advanced")
  assert.equal(
    fixture.platform.data.profiles[profileKey].disableAutoManageLaunchOptions,
    true,
  )

  for (const snapshot of [
    null,
    { ...fixture.store.snapshot(), status: "loading" },
  ]) {
    if (snapshot) publish(snapshot)
    await settle()
    assert.equal(api().waitingForApp, true)
    assert.equal(api().showApply, false)
    assert.equal(api().canManuallyChange, false)
    api().apply()
    api().revert()
    api().reset()
    api().requestDeleteAllBackups()
    await settle()
    assert.equal(api().pendingConfirmation.type, "deleteAllBackups")
    api().cancel()
    await settle()
  }
  assert.deepEqual(fixture.events, ["save", "save"])
  publish(fixture.store.snapshot())
  await settle()
  assert.equal(api().waitingForApp, false)
  assert.equal(api().canManuallyChange, true)
  assert.equal(api().activeTab, "__advanced")
})

test("a loading snapshot dismisses a pending deletion before the app is ready again", async (t) => {
  const { api, store, events } = await appMachine(t, [{ id: "one" }])
  api().requestDeleteOption("one")
  await settle()
  const dialog = api()
  assert.equal(dialog.pendingConfirmation.type, "deleteOption")
  store.emit({ status: "loading" })
  await settle()
  assert.equal(api().pendingConfirmation, null)
  store.emit()
  await settle()
  dialog.confirm()
  api().selectTab("global")
  await settle()
  assert.equal(api().activeTab, "global")
  assert.deepEqual(events, [])
})

test("a disabled dropdown keeps an edit target without displaying an active command", async (t) => {
  const { api, settings } = await appMachine(t, [
    { id: "one", valueId: "mode", off: "--never-run" },
    { id: "two", valueId: "mode", off: "--also-ignored" },
  ])
  assert.equal(api().localItems[0].selectedOption.id, "one")
  settings.actions.setAppLaunchOptionState(profileKey, "one", false)
  await settle()
  const row = api().localItems[0]
  assert.equal(row.selectedId, undefined)
  assert.equal(row.actionTargetId, "two")
  assert.equal(row.selectedOption, undefined)
  assert.equal(api().tabCounts.local, 0)
})

for (const scope of ["local", "global"]) {
  test(`a split ${scope} dropdown only displays a selection on its own tab`, async (t) => {
    const { api } = await appMachine(t, [
      {
        id: "a",
        valueId: "mode",
        group: "Tools",
        enableGlobally: scope === "global",
      },
      { id: "b", valueId: "mode" },
      { id: "c", valueId: "mode" },
    ])
    const main = () => api()[`${scope}Items`][0]
    const tools = () => api().groupedItems.Tools[scope][0]
    assert.equal(main().selectedId, undefined)
    assert.equal(main().actionTargetId, "c")
    assert.equal(api().tabCounts[scope], 0)
    assert.equal(tools().selectedId, "a")
    assert.equal(api().tabCounts.Tools, 1)

    api().selectValueId("mode", "b")
    await settle()
    assert.equal(main().selectedId, "b")
    assert.equal(main().actionTargetId, "b")
    assert.equal(api().tabCounts[scope], 1)
    assert.equal(tools().selectedId, undefined)
    assert.equal(tools().actionTargetId, "a")
    assert.equal(api().tabCounts.Tools, 0)
  })
}

test("live scope and profile updates publish changes and release subscriptions", async (t) => {
  const { api, actor, store, settings, preferences, events } =
    await appMachine(t)
  assert.equal(store.subscriptions, 1)
  assert.equal(api().showApply, true)
  assert.equal(api().canManuallyChange, false)
  assert.equal(api().showInactiveAutoManageWarning, true)
  assert.equal(
    api().inactiveMessage,
    "The DLO command is missing from this app's launch options.",
  )
  let updates = 0
  actor.subscribe(() => updates++)
  preferences.setState((state) => {
    state.autoManageByScope.games = false
  })
  await settle()
  assert.ok(updates)
  assert.equal(api().showInactiveAutoManageWarning, true)
  assert.equal(api().scopeLabel, "Games")
  assert.equal(
    api().inactiveMessage,
    "Games is off and the DLO command is not present in the app's launch options.",
  )
  store.emit({ status: "loading" })
  await settle()
  assert.equal(api().state, "ready")
  assert.equal(api().waitingForApp, true)
  assert.equal(api().canManuallyChange, false)
  api().apply()
  store.emit({ status: "unknown", isAuthoritative: false })
  await settle()
  assert.equal(api().showApply, false)
  assert.equal(api().canManuallyChange, false)
  api().apply()
  await settle()
  assert.deepEqual(events, [])
  updates = 0
  settings.actions.setAppOriginalLaunchOptions(profileKey, "changed")
  await settle()
  assert.ok(updates)
  actor.stop()
  assert.equal(store.subscriptions, 0)
  const revision = actor.service.context.get("revision")
  preferences.setState((state) => {
    state.showCommands = false
  })
  settings.actions.setAppOriginalLaunchOptions(profileKey, "")
  await settle()
  assert.equal(actor.service.context.get("revision"), revision)
})

test("app rows use hierarchy and sort preferences, count active commands and select local versus global values", async (t) => {
  const { api, settings, preferences } = await appMachine(t, [
    { id: "parent" },
    { id: "child", name: "parent child", off: "--off" },
    { id: "shared", enableGlobally: true },
    { id: "a", group: "Video", valueId: "quality" },
    { id: "b", group: "Video", valueId: "quality", enableGlobally: true },
    { id: "c", group: "Video", valueId: "mode" },
    { id: "d", group: "Video", valueId: "mode" },
    { id: "silent", group: "Audio" },
  ])
  assert.deepEqual(api().groups, ["Audio", "Video"])
  assert.deepEqual(api().tabCounts, {
    local: 1,
    global: 1,
    Audio: 0,
    Video: 2,
    __active: 4,
  })
  assert.equal(api().localItems[1].indentLevel, 1)
  assert.equal(api().localItems[1].displayName, "child")
  assert.equal(api().activeItems("local")[0].indentLevel, 0)
  assert.deepEqual(
    api()
      .activeItems("global")
      .map((row) => row.selectedId),
    ["shared", "b"],
  )
  assert.equal(api().globalItems[0].isChecked, true)
  assert.equal(api().groupedItems.Video.global.length, 1)
  assert.deepEqual(
    api().groupedItems.Video.global[0].choices.map((item) => item.id),
    ["b", "a"],
  )
  assert.equal(api().groupedItems.Video.global[0].selectedId, "b")
  api().selectValueId("quality", "missing")
  await settle()
  assert.equal(api().groupedItems.Video.global[0].selectedId, "b")
  api().toggleOption("parent", true)
  api().toggleOption("shared", false)
  api().selectValueId("quality", "a")
  api().selectValueId("mode", "d")
  api().setOriginalLaunchOptions("--old")
  await settle()
  assert.deepEqual(api().tabCounts, {
    local: 3,
    global: 0,
    Audio: 0,
    Video: 2,
    __active: 5,
  })
  assert.equal(api().groupedItems.Video.local[0].selectedId, "d")
  assert.equal(api().groupedItems.Video.global[0].selectedId, "a")
  assert.deepEqual(
    api()
      .activeItems("local")
      .map((row) => [row.selectedId, row.indentLevel]),
    [
      ["parent", 0],
      ["child", 1],
      ["d", 0],
    ],
  )
  const [picker] = api().activeItems("global")
  assert.equal(picker.actionTargetId, "a")
  assert.deepEqual(
    picker.choices.map((item) => item.id),
    ["b", "a"],
  )
  assert.equal(settings.actions.getAppLaunchOptionState("other", "a"), true)
  assert.equal(settings.actions.getAppLaunchOptionState("other", "d"), false)
  preferences.setState((state) => {
    state.useHierarchy = false
    state.showCommands = false
    state.launchOptionSort = "local-alphabetical"
  })
  await settle()
  assert.deepEqual(api().groupSectionOrder, ["local", "global"])
  assert.equal(api().showCommands, false)
  assert.equal(api().localItems[1].indentLevel, 0)
})

async function dropdownWithPendingSave(t, global) {
  const fixture = await appMachine(
    t,
    [
      { id: "a", valueId: "mode", enableGlobally: global },
      { id: "b", valueId: "mode" },
    ],
    ({ platform }) => {
      platform.data.profiles = {
        [profileKey]: { state: { a: true }, originalLaunchOptions: "" },
        other: { state: { b: true }, originalLaunchOptions: "" },
      }
    },
  )
  const { platform, settings } = fixture
  const original = structuredClone(settings.persisted())
  const gate = Promise.withResolvers()
  const save = platform.saveSettings
  platform.saveSettings = () => {
    platform.saveSettings = save
    return gate.promise
  }
  const editor = startMachine(t, launchOptionEditorMachine, connectEditor, {
    mode: "edit",
    launchOptionId: "a",
    settings,
  })
  return { ...fixture, original, gate, editor }
}

for (const scope of ["local", "global"]) {
  for (const timing of ["before", "after"]) {
    test(`a ${scope} choice made ${timing} command rollback cannot activate the restored command`, async (t) => {
      const { api, settings, gate, original, events, notifications } =
        await dropdownWithPendingSave(t, scope === "global")
      const b = original.launchOptions.find((item) => item.id === "b")
      settings.actions.updateLaunchOption(b, "on", "--preview", false)
      await settle()
      const menu = api()
      assert.equal(menu[`${scope}Items`][0].choices[0].on, "--preview")
      if (timing === "before") {
        menu.selectValueId("mode", "b")
        await settle()
        assert.equal(api()[`${scope}Items`][0].selectedId, "b")
      }
      gate.reject(Error("edit failed"))
      await settle()
      if (timing === "after") {
        menu.selectValueId("mode", "b")
        await settle()
      }
      assert.deepEqual(settings.persisted(), original)
      assert.deepEqual(settings.store.state, original)
      assert.deepEqual(events, [])
      assert.match(notifications.at(-1).body, /dropdown changed/)
    })
  }

  test(`a failed duplicate cannot replay a ${scope} selection against the remaining values`, async (t) => {
    const { api, settings, gate, editor, original, events, notifications } =
      await dropdownWithPendingSave(t, scope === "global")
    editor.api().duplicateValue("b")
    await settle()
    editor.actor.stop()
    const row = api()[`${scope}Items`][0]
    const copy = row.choices.find(({ id }) => id !== "a" && id !== "b")
    api().selectValueId("mode", copy.id)
    await settle()
    assert.equal(api()[`${scope}Items`][0].selectedId, copy.id)
    gate.reject(Error("duplicate failed"))
    await assert.rejects(settings.flush(), /dropdown changed/)
    await settle()
    assert.deepEqual(settings.persisted(), original)
    assert.deepEqual(settings.store.state, original)
    assert.deepEqual(events, [])
    assert.match(notifications.at(-1).body, /dropdown changed/)
  })
}

test("a stale global menu cannot clear profiles after another choice changes", async (t) => {
  const { api, platform, settings, events, notifications } = await appMachine(
    t,
    [
      { id: "a", valueId: "mode", enableGlobally: true },
      { id: "b", valueId: "mode" },
    ],
    ({ platform }) => {
      platform.data.profiles = { other: { state: { a: true } } }
    },
  )
  const stale = api()
  platform.data.launchOptions[0].on = "--restored"
  await settings.load()
  stale.selectValueId("mode", "b")
  await settle()
  assert.deepEqual(events, [])
  assert.deepEqual(settings.persisted().profiles.other.state, { a: true })
  assert.match(notifications.at(-1).body, /dropdown changed/)
  api().selectValueId("mode", "b")
  await settle()
  assert.equal(api().globalItems[0].selectedId, "b")
  assert.deepEqual(settings.persisted().profiles.other.state, {})
})

for (const timing of ["before", "after"]) {
  test(`a Local choice made ${timing} scope rollback cannot change global defaults`, async (t) => {
    const { api, settings, gate, editor, original, events } =
      await dropdownWithPendingSave(t, true)
    editor.api().setField("enableGlobally", false)
    await settle()
    editor.actor.stop()
    const local = api()
    assert.equal(local.localItems.length, 1)
    const select = async () => {
      local.selectValueId("mode", "b")
      await settle()
    }
    if (timing === "before") {
      await select()
      assert.equal(api().localItems[0].selectedId, "b")
    }
    gate.reject(Error("scope change failed"))
    await assert.rejects(
      settings.flush(),
      timing === "before" ? /dropdown changed/ : /scope change failed/,
    )
    await settle()
    if (timing === "after") await select()
    assert.equal(api().globalItems[0].selectedId, "a")
    assert.deepEqual(settings.persisted(), original)
    assert.deepEqual(settings.store.state, original)
    assert.deepEqual(events, [])
  })
}

for (const action of ["toggleOption", "duplicateOption"]) {
  for (const timing of ["before", "after"]) {
    test(`${action} ${timing} a failed detach cannot act on the restored dropdown`, async (t) => {
      const { api, settings, gate, original, events, notifications } =
        await dropdownWithPendingSave(t, false)
      const b = original.launchOptions[1]
      settings.actions.updateLaunchOption(b, "valueId", "", false)
      await settle()
      const standalone = api()
      assert.equal(
        standalone.localItems.find((row) => row.selectedId === "b").choices
          .length,
        0,
      )
      const act = async () => {
        if (action === "toggleOption") standalone.toggleOption("b", true)
        else standalone.duplicateOption("b")
        await settle()
      }
      if (timing === "before") {
        await act()
        if (action === "toggleOption")
          assert.equal(settings.store.state.profiles[profileKey].state.b, true)
        else assert.equal(settings.store.state.launchOptions.length, 3)
      }
      gate.reject(Error("detach failed"))
      await settle()
      if (timing === "after") await act()
      assert.deepEqual(settings.persisted(), original)
      assert.deepEqual(settings.store.state, original)
      assert.deepEqual(events, [])
      assert.match(notifications.at(-1).body, /changed/)
    })
  }
}

test("duplicate copies only the reviewed dropdown on a successful save", async (t) => {
  const { api, settings, events } = await appMachine(t, [
    { id: "a", valueId: "mode" },
    { id: "b", valueId: "mode" },
    { id: "c" },
  ])
  api().duplicateOption("a")
  await settle()
  const copies = settings.persisted().launchOptions.slice(0, 2)
  assert.equal(copies[0].valueId, copies[1].valueId)
  assert.notEqual(copies[0].valueId, "mode")
  assert.deepEqual(
    copies.map((item) => item.name),
    ["a (Copy)", "b (Copy)"],
  )
  assert.deepEqual(events, ["save"])
})

test("a failed move cannot replay deletion of a value now in another dropdown", async (t) => {
  const { api, settings, gate, original, events } =
    await dropdownWithPendingSave(t, false)
  const [a] = original.launchOptions
  settings.actions.updateLaunchOption(a, "valueId", "other", false)
  await settle()
  api().requestDeleteOption("a")
  await settle()
  assert.deepEqual(api().pendingConfirmation.ids, ["a"])
  api().confirm()
  await settle()
  gate.reject(Error("move failed"))
  await assert.rejects(settings.flush(), /dropdown changed/)
  assert.deepEqual(settings.persisted(), original)
  assert.deepEqual(settings.store.state, original)
  assert.deepEqual(events, [])
})

test("imported groups have distinct tab IDs and numeric badges even for reserved names", async (t) => {
  const { api, settings } = await appMachine(t)
  const names = [
    "local",
    "global",
    "Active",
    "__active",
    "__advanced",
    "__presets",
    "__proto__",
    "group:local",
    "constructor",
  ]
  settings.actions.batchCreateLaunchOptions(
    names.map((group) =>
      launchOptionFactory({
        group,
        name: group,
        on: "--group",
        enableGlobally: true,
      }),
    ),
  )
  await settings.flush()
  const { groups, groupTabId, tabCounts, groupedItems } = api()
  assert.equal(groups.length, names.length)
  const ids = new Set([
    "local",
    "global",
    "__active",
    "__advanced",
    "__presets",
  ])
  assert.equal(tabCounts.__active, names.length)
  assert.equal(tabCounts.local, 0)
  assert.equal(tabCounts.global, 0)
  for (const name of names) {
    const id = groupTabId(name)
    assert.ok(!ids.has(id))
    ids.add(id)
    assert.equal(tabCounts[id], 1)
    assert.equal(groupedItems[name].global[0].launchOption.name, name)
    api().selectTab(id)
    await settle()
    assert.equal(api().activeTab, id)
  }
  api().renameGroup("constructor", "global")
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().activeTab, groupTabId("global"))
  assert.equal(api().tabCounts[groupTabId("global")], 2)
  api().requestDeleteGroup("global")
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().activeTab, "local")
})

test("a failed rename cannot replay a group deletion against the restored group", async (t) => {
  const { api, settings, platform } = await appMachine(t, [
    { id: "one", group: "A" },
  ])
  const gate = Promise.withResolvers()
  const save = platform.saveSettings
  platform.saveSettings = async () => {
    platform.saveSettings = save
    await gate.promise
  }
  settings.actions.updateLaunchOptionsGroup("A", "B")
  const rejected = assert.rejects(settings.flush(), /rename failed/)
  api().requestDeleteGroup("B")
  await settle()
  api().confirm()
  await settle()
  const deletion = assert.rejects(settings.flush(), /group changed/)
  gate.reject(Error("rename failed"))
  await Promise.all([rejected, deletion])
  assert.equal(settings.store.state.launchOptions[0].group, "A")
  assert.equal(platform.data.launchOptions[0].group, "A")
})

for (const action of ["renameGroup", "deleteGroup", "deleteOption"]) {
  test(`refreshing a library invalidates a stale ${action} confirmation`, async (t) => {
    const { api, platform, settings, events } = await appMachine(t, [
      { id: "a", name: "Old", group: "G" },
    ])
    if (action === "renameGroup") api().renameGroup("G", "New")
    else if (action === "deleteGroup") api().requestDeleteGroup("G")
    else api().requestDeleteOption("a")
    await settle()
    const stale = api()
    assert.equal(stale.pendingConfirmation.type, action)
    const replacement = launchOptionFactory({
      id: action === "renameGroup" ? "b" : "a",
      group: action === "deleteOption" ? "Other" : "G",
      name: "Restored",
    })
    platform.data.launchOptions = [replacement]
    await settings.load()
    await settle()
    assert.equal(api().pendingConfirmation, null)
    stale.confirm()
    await settle()
    // A cached action menu or group form can outlive that same refresh.
    if (action === "renameGroup") stale.renameGroup("G", "Other")
    else if (action === "deleteGroup") stale.requestDeleteGroup("G")
    else stale.requestDeleteOption("a")
    await settle()
    assert.equal(api().pendingConfirmation, null)
    assert.deepEqual(settings.store.state.launchOptions, [replacement])
    assert.deepEqual(events, [])
  })
}

test("a failed move cannot expand a confirmed rename on replay", async (t) => {
  const { api, settings, platform, notifications } = await appMachine(t, [
    { id: "a", group: "G" },
    { id: "b", group: "G" },
  ])
  const gate = Promise.withResolvers()
  const save = platform.saveSettings
  platform.saveSettings = () => {
    platform.saveSettings = save
    return gate.promise
  }
  const before = settings.persisted()
  settings.actions.updateLaunchOption(
    before.launchOptions[1],
    "group",
    "H",
    false,
  )
  api().renameGroup("G", "Renamed")
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().activeTab, "Renamed")
  gate.reject(Error("move failed"))
  await settle()
  assert.deepEqual(settings.store.state, before)
  assert.deepEqual(settings.persisted(), before)
  assert.match(notifications.at(-1).body, /group changed/)
  assert.equal(api().activeTab, "local")
})

test("group rename and deletion wait for confirmation, block conflicting actions and fall back when a group disappears", async (t) => {
  const { api, settings, events, send } = await appMachine(t, [
    { id: "one", group: "A" },
    { id: "two", group: "B" },
    { id: "three", group: "C" },
  ])
  await send({ type: "SELECT_TAB", tab: "__advanced" })
  assert.equal(api().activeTab, "__advanced")
  api().renameGroup("C", "")
  api().requestDeleteGroup("B")
  api().apply()
  api().toggleOption("one", true)
  await settle()
  assert.deepEqual(api().pendingConfirmation, {
    type: "renameGroup",
    group: "C",
    nextGroup: "",
  })
  api().cancel()
  api().confirm()
  await settle()
  assert.deepEqual(events, [])
  api().renameGroup("C", "")
  await settle()
  await send({ type: "CONFIRM", confirmationId: api().confirmationId })
  assert.equal(api().activeTab, "local")
  api().renameGroup("A", "B")
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().activeTab, "B")
  assert.deepEqual(api().groups, ["B"])
  api().requestDeleteGroup("B")
  await settle()
  assert.deepEqual(api().pendingConfirmation, {
    type: "deleteGroup",
    group: "B",
    ids: ["one", "two"],
  })
  api().cancel()
  api().confirm()
  await settle()
  assert.equal(api().pendingConfirmation, null)
  assert.deepEqual(api().groups, ["B"])
  api().requestDeleteGroup("B")
  await settle()
  await send({ type: "CONFIRM", confirmationId: api().confirmationId })
  assert.equal(api().activeTab, "local")
  assert.deepEqual(api().groups, [])
  assert.equal(api().localItems.length, 1)
  settings.actions.updateLaunchOptionsGroup("", "External")
  api().selectTab("External")
  await settle()
  assert.equal(api().activeTab, "External")
  settings.actions.updateLaunchOptionsGroup("External", "Moved")
  settings.actions.updateLaunchOptionsGroup("Moved", "External")
  await settle()
  assert.equal(api().activeTab, "local")
})

test("option confirmations freeze the requested IDs and remove value siblings and profile state", async (t) => {
  const { api, settings } = await appMachine(t, [
    { id: "one", valueId: "set" },
    { id: "two", valueId: "set" },
    { id: "three" },
  ])
  api().requestDeleteOption("unknown")
  await settle()
  assert.equal(api().pendingConfirmation, null)
  api().requestDeleteOption("three")
  await settle()
  assert.equal(api().pendingConfirmation.name, "three")
  api().cancel()
  api().selectValueId("set", "two")
  api().requestDeleteOption("one")
  await settle()
  assert.equal(api().pendingConfirmation.type, "deleteOption")
  assert.deepEqual(api().pendingConfirmation.ids, ["one", "two"])
  settings.actions.createLaunchOption({ id: "late", valueId: "set" })
  api().confirm()
  await settle()
  assert.equal(api().pendingConfirmation, null)
  assert.deepEqual(settings.persisted().profiles[profileKey].state, {})
  assert.deepEqual(
    settings.persisted().launchOptions.map((item) => item.id),
    ["late", "three"],
  )
  api().requestDeleteOption("three")
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().localItems.length, 1)
})

test("Apply authorizes only the command displayed by its own render", async (t) => {
  const { api, store, events, notifications } = await appMachine(t)
  const view = api()
  store.command = "--updated"
  store.emit()
  await settle()
  assert.equal(api().showApply, true)
  view.apply()
  await settle()
  assert.deepEqual(events, [])
  assert.equal(store.command, "--updated")
  assert.equal(notifications.at(-1).tone, "error")
  assert.match(notifications.at(-1).body, /changed/)

  api().apply()
  await settle()
  assert.deepEqual(events, ["backup", "save", "write"])
  assert.equal(api().originalLaunchOptions, "--updated")
})

test("apply is exclusive and uses sync, revert and reset require manual control", async (t) => {
  const { api, store, events, notifications } = await appMachine(t)
  const gate = Promise.withResolvers()
  store.isLauncherReady = () => gate.promise
  api().apply()
  api().apply()
  await settle()
  assert.equal(api().state, "applying")
  store.emit()
  await settle()
  assert.equal(api().state, "applying")
  gate.resolve(true)
  await settle()
  assert.equal(api().state, "ready")
  assert.deepEqual(events, ["backup", "save", "write"])
  assert.equal(api().originalLaunchOptions, "--custom")
  assert.equal(notifications[0].body, "launcher")
  store.emit()
  api().revert()
  await settle()
  assert.equal(api().showRevert, true)
  assert.equal(store.command, "launcher")
  api().setDisableAutoManage(true)
  await settle()
  api().revert()
  await settle()
  assert.equal(store.command, "--custom")
  assert.equal(notifications.at(-1).body, "--custom")
  store.command = "launcher --wrapper"
  store.emit()
  api().reset()
  await settle()
  assert.equal(api().showReset, false)
  assert.equal(store.command, "launcher --wrapper")
  store.command = "launcher"
  store.emit()
  await settle()
  assert.equal(api().showReset, true)
  api().reset()
  await settle()
  assert.equal(store.command, "")
  assert.equal(notifications.at(-1).body, "(empty)")
})

test("unsupported capabilities hide controls and reject actions even when sent directly", async (t) => {
  const { api, events, notifications } = await appMachine(
    t,
    [],
    ({ store, platform }) => {
      for (const key of Object.keys(store.capabilities))
        store.capabilities[key] = false
      platform.pickFile = async () => {
        throw new Error("unexpected picker")
      }
    },
  )
  assert.equal(api().canManuallyChange, false)
  assert.equal(api().showApply, false)
  assert.equal(api().showInactiveAutoManageWarning, false)
  assert.equal(api().canBrowseOverride, false)
  api().apply()
  api().reset()
  api().revert()
  api().setDisableAutoManage(true)
  api().setOriginalLaunchOptions("bad")
  api().setOverrideCommandEnabled(true)
  api().setOverrideCommand("bad")
  api().browseOverride()
  api().requestDeleteAllBackups()
  await settle()
  assert.equal(api().pendingConfirmation, null)
  assert.deepEqual(events, [])
  assert.deepEqual(notifications, [])
})

test("Revert and destructive Apply require support for original commands", async (t) => {
  const { api, store, events, settings } = await appMachine(
    t,
    [],
    ({ store, platform }) => {
      store.capabilities.originalLaunchOptions = false
      store.capabilities.autoManage = false
      platform.data.profiles = {
        [profileKey]: { state: {}, originalLaunchOptions: "--hidden" },
      }
    },
  )
  assert.equal(api().showApply, false)
  assert.equal(api().showRevert, false)
  assert.equal(api().originalLaunchOptions, "")
  api().revert()
  api().apply()
  await settle()
  assert.deepEqual(events, [])
  assert.equal(
    settings.persisted().profiles[profileKey].originalLaunchOptions,
    "--hidden",
  )
  store.command = ""
  store.emit()
  await settle()
  assert.equal(api().showApply, true)
})

for (const browse of [false, true]) {
  for (const stop of [false, true]) {
    test(`${browse ? "Browse" : "an app edit"} reports its own failure despite a newer save${stop ? " after unmount" : ""}`, async (t) => {
      const { settings, api, actor, platform, notifications } =
        await appMachine(t)
      const gate = Promise.withResolvers()
      const save = platform.saveSettings
      platform.saveSettings = () => {
        platform.saveSettings = save
        return gate.promise
      }
      const unsubscribe = settings.store.subscribe(() => {
        unsubscribe()
        settings.actions.setAppOverrideCommand("other", "queued")
      })
      if (browse) {
        platform.pickFile = async () => "/attempt"
        api().browseOverride()
      } else api().setOriginalLaunchOptions("--attempt")
      await settle()
      if (stop) actor.stop()
      gate.reject(Error("first failed"))
      await settings.flush()
      await settle()
      assert.equal(platform.data.profiles.other.overrideCommand, "queued")
      assert.equal(platform.data.profiles[profileKey], undefined)
      assert.equal(notifications.length, 1)
      assert.equal(notifications[0].tone, "error")
      assert.equal(notifications[0].body, "first failed")
      if (!stop) assert.equal(api().state, "ready")
    })
  }
}

test("Browse rechecks picker readiness even for a previously enabled button", async (t) => {
  const { api, platform } = await appMachine(t)
  let picks = 0
  platform.pickFile = async () => {
    picks++
    return "/game"
  }
  const ready = api()
  assert.equal(ready.canBrowseOverride, true)
  platform.canPickFile = false
  assert.equal(api().canBrowseOverride, false)
  ready.browseOverride()
  await settle()
  assert.equal(picks, 0)
  assert.equal(api().state, "ready")
  platform.canPickFile = true
  assert.equal(api().canBrowseOverride, true)
  api().browseOverride()
  await settle()
  assert.equal(picks, 1)
  assert.equal(api().overrideCommand, "/game")
})

test("override browsing handles cancel, path formatting and disposal while the picker is open", async (t) => {
  const { api, actor, platform } = await appMachine(t)
  platform.pickFile = async () => null
  api().setOverrideCommandEnabled(true)
  api().setOverrideCommand("manual")
  api().browseOverride()
  await settle()
  assert.equal(api().overrideCommandEnabled, true)
  assert.equal(api().overrideCommand, "manual")
  platform.pickFile = async () => "/a path"
  platform.formatExecutablePath = (path) => '"' + path + '"'
  api().browseOverride()
  await settle()
  assert.equal(api().overrideCommand, '"/a path"')
  const gate = Promise.withResolvers()
  platform.pickFile = () => gate.promise
  api().browseOverride()
  await settle()
  actor.stop()
  gate.resolve("too late")
  await settle()
  assert.equal(api().overrideCommand, '"/a path"')
})

test("delete-all is scoped, cancellable and rechecks backup support on confirm", async (t) => {
  const { api, store, platform, notifications } = await appMachine(t)
  platform.backups = [{ key: profileKey }, { key: "another" }]
  api().requestDeleteAllBackups()
  await settle()
  assert.deepEqual(api().pendingConfirmation, { type: "deleteAllBackups" })
  api().cancel()
  api().confirm()
  await settle()
  assert.equal(platform.backups.length, 2)
  api().requestDeleteAllBackups()
  await settle()
  store.capabilities.backups = false
  api().confirm()
  await settle()
  assert.equal(platform.backups.length, 2)
  store.capabilities.backups = true
  api().requestDeleteAllBackups()
  await settle()
  api().confirm()
  await settle()
  assert.deepEqual(platform.backups, [{ key: "another" }])
  assert.equal(notifications.at(-1).tone, "success")
  assert.equal(api().pendingConfirmation, null)
})

test("failed actions report errors and return to ready without a stale confirmation", async (t) => {
  const { api, platform, store, notifications } = await appMachine(t)
  store.isLauncherReady = async () => false
  api().apply()
  await settle()
  assert.equal(store.command, "--custom")
  assert.match(notifications.at(-1).body, /missing/)
  store.command = "--external"
  api().apply()
  await settle()
  assert.match(notifications.at(-1).body, /changed/)
  platform.deleteAllBackups = async () => {
    throw new Error("denied")
  }
  api().requestDeleteAllBackups()
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().pendingConfirmation, null)
  assert.equal(notifications.at(-1).body, "denied")
  platform.saveSettings = async () => {
    throw new Error("disk full")
  }
  api().setOriginalLaunchOptions("unsaved")
  await settle()
  assert.equal(api().originalLaunchOptions, "--custom")
  assert.equal(notifications.at(-1).body, "disk full")
  assert.equal(notifications.length, 4)
  assert.ok(notifications.every((item) => item.tone === "error"))
  assert.equal(api().state, "ready")
})

test("a hosted app waits for the provider's retry without loading or reporting its error twice", async (t) => {
  const fixture = setup(t)
  let reads = 0
  fixture.platform.loadSettings = async () => {
    if (++reads === 1) throw Error("offline")
    return {}
  }
  const notifications = []
  const { api } = startMachine(t, appLaunchOptionsMachine, connect, {
    ...fixture,
    appId,
    loadSettings: false,
    onNotify: (notice) => notifications.push(notice),
  })
  await settle()
  assert.equal(reads, 0)
  await assert.rejects(fixture.settings.load(), /offline/)
  await settle()
  assert.equal(api().state, "loading")
  assert.deepEqual(notifications, [])
  await fixture.settings.load()
  await settle()
  assert.equal(api().state, "ready")
  assert.equal(reads, 2)
})

test("a retired app machine drops a delayed load error and skips late subscriptions", async (t) => {
  const fixture = setup(t)
  const pending = Promise.withResolvers()
  let reads = 0,
    subscriptions = 0
  fixture.platform.loadSettings = () => {
    reads++
    return pending.promise
  }
  fixture.store.subscribeApp = () => {
    subscriptions++
    return () => {}
  }
  const notifications = []
  const mount = () =>
    startMachine(t, appLaunchOptionsMachine, connect, {
      ...fixture,
      appId,
      onNotify: (notice) => notifications.push(notice),
    })
  mount()
  await settle()
  fixture.settings.dispose()
  mount()
  pending.reject(Error("late error"))
  await settle()
  assert.equal(reads, 1)
  assert.equal(subscriptions, 1)
  assert.deepEqual(notifications, [])
})

test("initial settings failure reports the error and a successful reload unlocks editing", async (t) => {
  const fixture = setup(t)
  fixture.platform.loadSettings = async () => {
    throw new Error("offline")
  }
  const notifications = []
  const { api } = startMachine(t, appLaunchOptionsMachine, connect, {
    ...fixture,
    appId,
    onNotify: (notification) => notifications.push(notification),
  })
  await settle()
  assert.equal(api().state, "loading")
  assert.equal(notifications[0].body, "offline")
  fixture.platform.loadSettings = async () => ({})
  await fixture.settings.load()
  await settle()
  assert.equal(api().state, "ready")
})

test("external changes invalidate a pending rename before the same name can be reused", async (t) => {
  const { api, settings } = await appMachine(t, [{ id: "a", group: "old" }])
  api().renameGroup("old", "new")
  await settle()
  settings.actions.updateLaunchOptionsGroup("old", "moved")
  settings.actions.createLaunchOption({ id: "replacement", group: "old" })
  api().confirm()
  await settle()
  assert.equal(api().pendingConfirmation, null)
  assert.deepEqual(api().groups, ["moved", "old"])
})

let launchOptionsLifecycle
const info = {
  COMMAND: "~/.dlo/run %command%",
  SHORT_SH_COMMAND_PATH: "~/.dlo/run",
  FULL_SH_COMMAND_PATH: "/home/deck/.dlo/run",
}
const autoManage = { steam: true, "steam-non-steam": true }
const profile = (originalLaunchOptions = "") => ({
  state: {},
  originalLaunchOptions,
})
let apps, writes, registrations, listeners

beforeEach(() => {
  apps = new Map()
  writes = []
  registrations = 0
  listeners = new Map()
  launchOptionsLifecycle = createLaunchOptionsLifecycle()
  globalThis.window = new EventTarget()
  globalThis.SteamClient = {
    Apps: {
      RegisterForAppDetails(appid, callback) {
        registrations++
        if (!listeners.has(appid)) listeners.set(appid, new Set())
        listeners.get(appid).add(callback)
        let registered = true
        queueMicrotask(() => {
          if (registered) callback({ ...apps.get(appid) })
        })
        return {
          unregister() {
            registered = false
            registrations--
            listeners.get(appid).delete(callback)
          },
        }
      },
      SetAppLaunchOptions(appid, value) {
        writes.push({ appid, value })
        const app = apps.get(appid)
        if (typeof app.strShortcutExe !== "undefined")
          app.strShortcutLaunchOptions = value
        else app.strLaunchOptions = value
        queueMicrotask(() => {
          for (const callback of listeners.get(appid) ?? [])
            callback({ ...app })
        })
      },
    },
  }
})

test("reload restores and reapplies an open and a closed Steam game without a page visit", async () => {
  for (const appid of [1, 2])
    apps.set(appid, { strLaunchOptions: info.COMMAND })
  await Promise.all([
    restoreAppLaunchOptions(
      launchOptionsLifecycle,
      1,
      profile("original"),
      info,
    ),
    restoreAppLaunchOptions(launchOptionsLifecycle, 2, profile(), info),
  ])
  assert.equal(apps.get(1).strLaunchOptions, "original")
  assert.equal(apps.get(2).strLaunchOptions, "")
  await Promise.all([
    applyProfileLaunchOptions(
      launchOptionsLifecycle,
      1,
      profile("original"),
      info,
      autoManage,
    ),
    applyProfileLaunchOptions(
      launchOptionsLifecycle,
      2,
      profile(),
      info,
      autoManage,
    ),
  ])
  assert.equal(apps.get(1).strLaunchOptions, info.COMMAND)
  assert.equal(apps.get(2).strLaunchOptions, info.COMMAND)
  assert.equal(registrations, 0)
})

test("reload resumes manual shortcut Apply even with auto-management disabled", async () => {
  apps.set(1, {
    strShortcutExe: "/bin/game",
    strShortcutLaunchOptions: info.COMMAND,
    strLaunchOptions: "",
  })
  const restored = await restoreAppLaunchOptions(
    launchOptionsLifecycle,
    1,
    profile("--original"),
    info,
  )
  assert.equal(apps.get(1).strShortcutLaunchOptions, "--original")
  await applyProfileLaunchOptions(
    launchOptionsLifecycle,
    1,
    profile("--original"),
    info,
    { steam: false, "steam-non-steam": false },
    restored,
  )
  assert.equal(apps.get(1).strShortcutLaunchOptions, info.COMMAND)
  assert.equal(writes.length, 2)
})

test("reload resumes manual Apply with empty original arguments and a per-app opt-out", async () => {
  const saved = { ...profile(), disableAutoManageLaunchOptions: true }
  const command = "/home/deck/.dlo/run %command%"
  apps.set(1, {
    strShortcutExe: "/bin/game",
    strShortcutLaunchOptions: command,
  })
  const restored = await restoreAppLaunchOptions(
    launchOptionsLifecycle,
    1,
    saved,
    info,
  )
  assert.equal(apps.get(1).strShortcutLaunchOptions, "")
  await applyProfileLaunchOptions(
    launchOptionsLifecycle,
    1,
    saved,
    info,
    { steam: false, "steam-non-steam": false },
    restored,
  )
  assert.equal(apps.get(1).strShortcutLaunchOptions, command)
  assert.equal(registrations, 0)
})

test("reload handoff cannot overwrite external edits or a changed saved original", async () => {
  for (const changedProfile of [false, true]) {
    apps.set(1, {
      strShortcutExe: "/bin/game",
      strShortcutLaunchOptions: info.COMMAND,
    })
    const restored = await restoreAppLaunchOptions(
      launchOptionsLifecycle,
      1,
      profile("--original"),
      info,
    )
    if (!changedProfile) apps.get(1).strShortcutLaunchOptions = "--external"
    const before = apps.get(1).strShortcutLaunchOptions
    await applyProfileLaunchOptions(
      launchOptionsLifecycle,
      1,
      profile(changedProfile ? "--changed" : "--original"),
      info,
      { steam: false, "steam-non-steam": false },
      restored,
    )
    assert.equal(apps.get(1).strShortcutLaunchOptions, before)
  }
  assert.equal(writes.length, 2)
})

test("a late reload handoff callback cannot write after dismount", async () => {
  apps.set(1, {
    strShortcutExe: "/bin/game",
    strShortcutLaunchOptions: info.COMMAND,
  })
  const restored = await restoreAppLaunchOptions(
    launchOptionsLifecycle,
    1,
    profile(),
    info,
  )
  const applying = applyProfileLaunchOptions(
    launchOptionsLifecycle,
    1,
    profile(),
    info,
    autoManage,
    restored,
  )
  launchOptionsLifecycle.active = false
  await applying
  assert.equal(apps.get(1).strShortcutLaunchOptions, "")
  assert.equal(writes.length, 1)
})

test("an eligible shortcut that was never taken over keeps its arguments", async () => {
  apps.set(1, {
    strShortcutExe: "/bin/game",
    strShortcutLaunchOptions: "--moondeck",
    strLaunchOptions: "",
  })
  await restoreAppLaunchOptions(launchOptionsLifecycle, 1, profile(), info)
  await applyProfileLaunchOptions(
    launchOptionsLifecycle,
    1,
    profile(),
    info,
    autoManage,
  )
  assert.equal(apps.get(1).strShortcutLaunchOptions, "--moondeck")
  assert.deepEqual(writes, [])
})

test("missing command metadata never authorizes restoration", async () => {
  apps.set(1, { strLaunchOptions: "--external" })
  await restoreAppLaunchOptions(launchOptionsLifecycle, 1, profile())
  assert.deepEqual(writes, [])
  assert.equal(registrations, 0)
})

test("Revert and external edits survive unload and startup", async () => {
  for (const [appid, current] of [
    [1, "--reverted"],
    [2, "--edited"],
  ]) {
    apps.set(appid, { strLaunchOptions: current })
    const saved = appid === 1 ? profile() : profile("--old")
    await restoreAppLaunchOptions(launchOptionsLifecycle, appid, saved, info)
    await applyProfileLaunchOptions(
      launchOptionsLifecycle,
      appid,
      saved,
      info,
      autoManage,
    )
    assert.equal(apps.get(appid).strLaunchOptions, current)
  }
  assert.deepEqual(writes, [])
})

test("startup respects Steam, shortcut and per-app auto-management opt-outs", async () => {
  apps.set(1, { strLaunchOptions: "" })
  apps.set(2, { strShortcutExe: "/bin/game", strShortcutLaunchOptions: "" })
  await applyProfileLaunchOptions(launchOptionsLifecycle, 1, profile(), info, {
    steam: false,
    "steam-non-steam": true,
  })
  await applyProfileLaunchOptions(launchOptionsLifecycle, 2, profile(), info, {
    steam: true,
    "steam-non-steam": false,
  })
  await applyProfileLaunchOptions(
    launchOptionsLifecycle,
    1,
    { ...profile(), disableAutoManageLaunchOptions: true },
    info,
    autoManage,
  )
  assert.deepEqual(writes, [])
})

test("missing shortcut details are not treated as an empty launch-options field", async () => {
  apps.set(1, { strShortcutExe: "/bin/game", strLaunchOptions: info.COMMAND })
  await restoreAppLaunchOptions(
    launchOptionsLifecycle,
    1,
    profile("--saved"),
    info,
  )
  await applyProfileLaunchOptions(
    launchOptionsLifecycle,
    1,
    profile(),
    info,
    autoManage,
  )
  assert.deepEqual(writes, [])
})

test("startup callbacks stop writing once the plugin dismounts", async () => {
  apps.set(1, { strLaunchOptions: "" })
  const applying = applyProfileLaunchOptions(
    launchOptionsLifecycle,
    1,
    profile(),
    info,
    autoManage,
  )
  launchOptionsLifecycle.active = false
  await applying
  assert.deepEqual(writes, [])
})

test("synchronous cached details are handled and unsubscribed", async () => {
  let unsubscribed = false
  apps.set(1, { strLaunchOptions: info.COMMAND })
  SteamClient.Apps.RegisterForAppDetails = (_appid, callback) => {
    listeners.set(1, new Set([callback]))
    callback(apps.get(1))
    return {
      unregister() {
        unsubscribed = true
      },
    }
  }
  await restoreAppLaunchOptions(launchOptionsLifecycle, 1, profile(), info)
  assert.equal(apps.get(1).strLaunchOptions, "")
  assert.equal(unsubscribed, true)
})

test("restoration waits for Steam to acknowledge its asynchronous write", async () => {
  apps.set(1, { strLaunchOptions: info.COMMAND })
  let acknowledge
  SteamClient.Apps.SetAppLaunchOptions = (_appid, value) => {
    acknowledge = () => {
      apps.get(1).strLaunchOptions = value
      for (const callback of listeners.get(1)) callback({ ...apps.get(1) })
    }
  }
  let finished = false
  const restoring = restoreAppLaunchOptions(
    launchOptionsLifecycle,
    1,
    profile(),
    info,
  ).then(() => {
    finished = true
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(finished, false)
  acknowledge()
  await restoring
  assert.equal(apps.get(1).strLaunchOptions, "")
  assert.equal(registrations, 0)
})

test("a delayed callback after timeout cannot overwrite a later value", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let callback,
    unsubscribed = false
  SteamClient.Apps.RegisterForAppDetails = (_appid, cb) => {
    callback = cb
    return {
      unregister() {
        unsubscribed = true
      },
    }
  }
  const restoring = restoreAppLaunchOptions(
    launchOptionsLifecycle,
    1,
    profile(),
    info,
  )
  t.mock.timers.tick(5000)
  await restoring
  callback({ strLaunchOptions: info.COMMAND })
  assert.deepEqual(writes, [])
  assert.equal(unsubscribed, true)
})

test("dismount leaves echo-only env split strings untouched", async () => {
  for (const flag of ["-S", "--split-string"]) {
    const wrapper = `bash -c 'env ${flag} echo ~/.dlo/run "$@"; exec "$@"' -- %command%`
    apps.set(1, { strLaunchOptions: wrapper })
    assert.equal(
      await restoreAppLaunchOptions(launchOptionsLifecycle, 1, profile(), info),
      undefined,
    )
    assert.equal(apps.get(1).strLaunchOptions, wrapper)
  }
  assert.deepEqual(writes, [])
})

test("reset from Presets clears only the current store profile selection", async (t) => {
  const { api, platform, events } = await appMachine(
    t,
    [{ id: "one" }],
    ({ platform }) => {
      platform.data.profiles = {
        [profileKey]: { state: { one: true }, originalLaunchOptions: "--keep" },
        other: { state: { one: true }, originalLaunchOptions: "--other" },
      }
    },
  )
  api().selectTab("__presets")
  await settle()
  api().resetSelection()
  await settle()
  assert.equal(api().pendingConfirmation.type, "resetSelection")
  assert.deepEqual(platform.data.profiles[profileKey].state, { one: true })
  api().confirm()
  await settle()
  assert.equal(api().activeTab, "__presets")
  assert.deepEqual(platform.data.profiles[profileKey].state, {})
  assert.equal(
    platform.data.profiles[profileKey].originalLaunchOptions,
    "--keep",
  )
  assert.deepEqual(platform.data.profiles.other.state, { one: true })
  assert.deepEqual(events, ["save"])
})

for (const change of ["file", "queued", "rendered", "command"]) {
  test(`Revert refuses a change to the reviewed target (${change})`, async (t) => {
    const { api, store, platform, settings, sync, notifications, events } =
      await appMachine(t, [], ({ store, platform }) => {
        store.command = "launcher"
        platform.data.profiles = {
          [profileKey]: {
            state: {},
            originalLaunchOptions: "--old",
            disableAutoManageLaunchOptions: true,
          },
        }
      })
    const view = api()
    const gate = Promise.withResolvers()
    if (change === "queued") sync.runForProfile(profileKey, () => gate.promise)
    if (change === "file")
      platform.data.profiles[profileKey].originalLaunchOptions = "--updated"
    if (change === "command") {
      store.command = "--updated"
      store.emit()
      await settle()
    }
    if (change === "queued") {
      view.revert()
      await settle()
    }
    if (change === "rendered" || change === "queued") {
      settings.actions.setAppOriginalLaunchOptions(profileKey, "--updated")
      await settings.flush()
    }
    if (change !== "queued") view.revert()
    gate.resolve()
    await settle()
    assert.equal(store.command, change === "command" ? "--updated" : "launcher")
    assert.equal(
      platform.data.profiles[profileKey].originalLaunchOptions,
      change === "command" ? "--old" : "--updated",
    )
    assert.equal(events.includes("write"), false)
    assert.equal(notifications.at(-1).tone, "error")
  })
}
