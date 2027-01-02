import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { compileFunction } from "node:vm"
import ts from "typescript"
import * as machines from "launch-options-core/machines"
import * as editor from "launch-options-core/machines/launch-option-editor"
import {
  appLaunchOptionsMachine,
  connect,
} from "launch-options-core/machines/app-launch-options"
import { appId, setup } from "launch-options-core/testing/core"
import { settle, startMachine } from "launch-options-core/testing/machine"

// Inspect the exact props passed to Decky and the independently hosted menu.
function component(path, modules) {
  const file = new URL(`../src/${path}.tsx`, import.meta.url)
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  })
  const exports = {}
  compileFunction(outputText, ["exports", "require"])(
    exports,
    (id) => modules[id],
  )
  return exports
}

function renderList(api, onEdit, props) {
  const elements = {}
  const jsx = (type, props) => (elements[type] = props)
  const modules = {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "@decky/ui": { Dropdown: "dropdown", Field: "field", Toggle: "toggle" },
    "../../../components/launch-option-focus": {},
    "../../../components/launch-option-action-button": {
      LaunchOptionActionButton: "menu",
    },
  }
  const { LaunchOptionList } = component(
    "teams/launch-options/components/launch-option-list",
    modules,
  )
  LaunchOptionList({
    api,
    items: api.localItems,
    onFocusTarget() {},
    onEdit,
    ...props,
  })
  return elements
}

async function openPage(t, fixture, id = appId) {
  let machine
  const jsx = (type, props) => ({ type, props })
  const { AppLaunchOptionsPage } = component(
    "teams/launch-options/views/[_appid]/index",
    {
      "react/jsx-runtime": { jsx, jsxs: jsx },
      react: { useState: (initial) => [initial], useEffect() {} },
      "@decky/ui": { useParams: () => ({ appid: id }) },
      "@zag-js/react": {
        useMachine(definition, props) {
          machine ??= startMachine(t, definition, connect, props)
          return machine.actor.service
        },
      },
      "launch-options-core/machines": machines,
      "../../../../components/plugin-provider": {
        usePlugin: () => fixture,
        useConfirmation() {},
      },
      "../../../../components/launch-option-focus": {},
      "../../../app-presets/app-presets": { AppPresets: "AppPresets" },
      "../../components/add-launch-option-row": { AddLaunchOptionRow: "add" },
      "../../components/inactive-auto-manage-warning": {
        InactiveAutoManageWarning: "inactive",
      },
      "../../components/launch-option-list": component(
        "teams/launch-options/components/launch-option-list",
        { "react/jsx-runtime": { jsx, jsxs: jsx } },
      ),
    },
  )
  function render() {
    const root = AppLaunchOptionsPage()
    return root.type(root.props)
  }
  render()
  await settle()
  return {
    ...machine,
    page: () => render().props.children.props.children.props,
  }
}

test("Decky opens Local with a live Active tab on its left and omits empty scopes", async (t) => {
  const fixture = setup(t)
  fixture.platform.data.launchOptions = [
    { id: "parent", name: "Video", group: "Graphics", on: "--video" },
    { id: "fps", name: "Video FPS", group: "Graphics", off: "--no-fps" },
    { id: "debug", name: "Debug", enableGlobally: true, on: "--debug" },
  ]
  await fixture.settings.load()
  const { api, page } = await openPage(t, fixture)
  const { tabs, activeTab, onShowTab, autoFocusContents } = page()
  assert.equal(activeTab, "local")
  assert.equal(autoFocusContents, true)
  assert.deepEqual(
    tabs.map((tab) => tab.title),
    ["Advanced", "Presets", "Active", "Local", "Global", "Graphics", "Hidden"],
  )
  const presets = tabs[1]
  onShowTab(presets.id)
  await settle()
  assert.equal(page().activeTab, presets.id)
  assert.equal(presets.content.type, "AppPresets")
  assert.equal(presets.content.props.appid, appId)
  const active = tabs[2]
  assert.equal(active.renderTabAddon().props.children, 2)
  onShowTab(active.id)
  await settle()
  assert.deepEqual(fixture.events, [])
  function sections() {
    const current = page()
    assert.equal(current.activeTab, active.id)
    const { content } = current.tabs[2]
    const children = content.type(content.props).props.children
    assert.equal(children[0].type, "inactive")
    assert.equal(
      children[0].props.message,
      "The DLO command is missing from this app's launch options.",
    )
    assert.equal(children[1].type, "add")
    assert.equal(children[1].props.actions, undefined)
    return children
      .flat()
      .filter((item) => item?.type === "div")
      .map((item) => item.props.children)
  }
  const [global, local] = sections()
  assert.equal(global[0].props.children.props.children, "Global")
  assert.equal(local[0].props.children.props.children, "Local")
  const { field } = renderList(api(), undefined, local[2].props)
  assert.equal(field.indentLevel, 0)
  assert.equal(field.label.style.flexDirection, "column")
  assert.equal(field.label.children[0].children, "Graphics")
  assert.equal(field.label.children[1], "Video FPS")
  assert.equal(
    renderList(api(), undefined, global[2].props).field.label,
    "Debug",
  )
  api().toggleOption("debug", false)
  api().toggleOption("fps", true)
  api().setOriginalLaunchOptions("--old")
  await settle()
  assert.equal(page().tabs[2].renderTabAddon().props.children, 1)
  assert.equal(sections().length, 1)
  const original = sections()[0][1].props
  assert.equal(original.label, "Original launch options")
  original.children.props.onChange({ target: { value: "  " } })
  await settle()
  assert.equal(page().tabs[2].renderTabAddon().props.children, 0)
  assert.deepEqual(sections(), [])
  onShowTab("local")
  await settle()
  assert.equal(page().activeTab, "local")
  api().hideOption(local[2].props.items[0].launchOption)
  await settle()
  const { content } = page().tabs.at(-1)
  const [hidden] = content.type(content.props).props.children
  assert.equal(hidden.props.label.props.style.flexDirection, "column")
  assert.equal(hidden.props.label.props.children[0].props.children, "Graphics")
  assert.equal(hidden.props.label.props.children[1], "Video FPS")
  assert.equal(hidden.props.description, undefined)
})

test("Decky hides a tree and the last tab restores one row or the whole tree", async (t) => {
  const fixture = setup(t)
  fixture.platform.data.launchOptions = [
    { id: "a", name: "Video", off: "--video" },
    { id: "b", name: "Video FPS", off: "--fps" },
  ]
  await fixture.settings.load()
  const { api, page } = await openPage(t, fixture)
  const { menu } = renderList(api(), undefined, {
    items: [api().localItems[0]],
  })
  menu.onHideWithChildren()
  await settle()
  assert.equal(api().localItems.length, 0)
  const hidden = () => page().tabs.at(-1)
  assert.equal(hidden().title, "Hidden")
  page().onShowTab(hidden().id)
  await settle()
  const buttons = (index) => {
    const { content } = hidden()
    const rows = content.type(content.props).props.children
    assert.equal(rows[0].props.label, "Video")
    const controls = rows[index].props.children.props
    assert.equal(controls.style.justifyContent, "flex-end")
    return controls.children.filter(Boolean).map((button) => button.props)
  }
  assert.deepEqual(
    buttons(0).map((b) => b.children),
    ["Unhide with children", "Unhide"],
  )
  assert.equal(buttons(1).length, 1)
  assert.equal(buttons(1)[0].children, "Unhide")
  buttons(0)[1].onClick()
  await settle()
  assert.equal(api().localItems[0].launchOption.id, "a")
  assert.equal(api().hiddenItems[0].launchOption.id, "b")
  api().hideOption(api().localItems[0].launchOption)
  await settle()
  buttons(0)[0].onClick()
  await settle()
  assert.equal(api().hiddenItems.length, 0)
  assert.equal(api().localItems.length, 2)
})

test("Decky opens the saved home tab and keeps manual tab changes local to the page", async (t) => {
  const fixture = setup(t)
  const { preferences, platform, settings, events } = fixture
  platform.preferences.load = () => ({ defaultTab: "active" })
  preferences.reload()
  await settings.load()
  const { page } = await openPage(t, fixture)
  const active = page().tabs.find((tab) => tab.title === "Active")
  assert.equal(page().activeTab, active.id)
  page().onShowTab("local")
  await settle()
  assert.equal(page().activeTab, "local")
  assert.equal(preferences.state.defaultTab, "active")
  assert.equal(platform.preferences.saved, undefined)
  assert.deepEqual(events, [])
})

test("Decky uses the route's app name for backup deletion and tolerates missing Steam metadata", async (t) => {
  const fixture = setup(t)
  await fixture.settings.load()
  const notes = []
  fixture.onNotify = (note) => notes.push(note)
  fixture.store.subscribeApp = (id, notify) => {
    notify({
      ...fixture.store.snapshot(),
      appId: id,
      profileKey: fixture.store.toProfileKey(id),
    })
    return () => {}
  }
  globalThis.window = {
    appStore: {
      GetAppOverviewByAppID(id) {
        if (id === 400) return { display_name: "Portal" }
        throw new Error("Steam is loading")
      },
    },
  }
  t.after(() => delete globalThis.window)
  for (const [id, name] of [
    ["400", "Portal"],
    ["620", "this app"],
  ]) {
    const { api, actor } = await openPage(t, fixture, id)
    api().requestDeleteAllBackups()
    await settle()
    api().confirm()
    await settle()
    assert.deepEqual(notes.pop(), {
      tone: "success",
      title: "Deleted original launch options backups",
      body: `All original launch options backups for ${name} have been deleted.`,
    })
    actor.stop()
  }
})

test("Decky highlights the active Off command while a blank selection stays uncolored", async (t) => {
  const fixture = setup(t)
  fixture.platform.data.launchOptions = [
    { id: "blank", name: "A", valueId: "mode", valueName: "Default", on: "  " },
    {
      id: "choice",
      name: "A",
      valueId: "mode",
      on: " --fast ",
      off: "--never",
    },
    { id: "off", name: "Z", off: " --off ", on: " " },
  ]
  await fixture.settings.load()
  const { api } = startMachine(t, appLaunchOptionsMachine, connect, {
    ...fixture,
    appId,
  })
  await settle()
  api().setOriginalLaunchOptions("  ")
  await settle()
  const [toggle, picker] = api().localItems
  assert.equal(toggle.isActive, true)
  assert.equal(toggle.isChecked, false)
  assert.equal(picker.isActive, false)
  assert.equal(api().tabCounts.local, 1)
  const render = (row) => renderList({ ...api(), localItems: [row] })
  const { field, toggle: control } = render(toggle)
  assert.equal(control.value, false)
  const off = field.description.children.children.find((part) => part?.style)
  assert.ok(off.style.color)
  assert.equal(off.children.join(""), "OFF: --off")
  assert.equal(render(picker).field.description.children, "Default")
  api().selectValueId("mode", "choice")
  await settle()
  const selected = api().localItems.find((row) => row.selectedId === "choice")
  const on = render(selected).field.description.children
  assert.equal(on.children.join(""), "ON: --fast")
  assert.equal(on.style.color, off.style.color)
  assert.equal(api().tabCounts.local, 2)
})

test("an empty picker keeps a working menu and accepts its first visible choice", async (t) => {
  const fixture = setup(t)
  fixture.platform.data.launchOptions = [
    { id: "elsewhere", group: "Tools", valueId: "mode", fallbackValue: true },
    { id: "here", valueId: "mode" },
  ]
  await fixture.settings.load()
  const { api } = startMachine(t, appLaunchOptionsMachine, connect, {
    ...fixture,
    appId,
  })
  await settle()
  const targets = []
  const { dropdown, menu } = renderList(
    {
      ...api(),
      duplicateOption: (id) => targets.push(["duplicate", id]),
      requestDeleteOption: (id) => targets.push(["remove", id]),
    },
    (id) => targets.push(["edit", id]),
  )
  assert.equal(dropdown.selectedOption, undefined)
  assert.equal(dropdown.strDefaultLabel, "None")
  assert.deepEqual(
    dropdown.rgOptions.map(({ data }) => data),
    ["here"],
  )
  menu.onEdit()
  menu.onDuplicate()
  menu.onDelete()
  assert.deepEqual(targets, [
    ["edit", "here"],
    ["duplicate", "here"],
    ["remove", "here"],
  ])
  dropdown.onChange(dropdown.rgOptions[0])
  await settle()
  assert.equal(renderList(api()).dropdown.selectedOption, "here")
})

function renderNestedMenu(api, id, onEdit) {
  const menus = []
  const jsx = (type, props) => {
    if (type === "menu") menus.push(props)
    return { type, props }
  }
  const { DropdownValueList } = component("components/dropdown-value-list", {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "@decky/ui": {},
    "react-icons/fa": {},
    react: { useCallback: (f) => f, useState: (initial) => [initial] },
    "launch-options-core/machines/launch-option-editor": editor,
    "./launch-option-focus": { useLaunchOptionFocus: () => ({}) },
    "./launch-option-action-button": { LaunchOptionActionButton: "menu" },
  })
  const rows = DropdownValueList({ api, onEdit }).props.children
  rows.type(rows.props)
  return menus[api.siblings.findIndex((item) => item.id === id)]
}

function renderEditor(api) {
  const jsx = (type, props) => ({ type, props })
  const { UpdateLaunchOptionForm } = component(
    "components/update-launch-option-form",
    {
      "react/jsx-runtime": { jsx, jsxs: jsx },
      "@decky/ui": {},
      "@zag-js/react": { useMachine: () => api },
      "launch-options-core/machines": {
        connectLaunchOptionEditor: (service) => service,
      },
      "./plugin-provider": { usePlugin: () => ({}) },
      "./launch-option-fields": { deleteLabel: () => "Delete" },
      "./dropdown-value-list": {},
    },
  )
  const form = UpdateLaunchOptionForm({ id: "copy", commonOnly: false })
  return form.type(form.props)
}

for (const nested of [false, true]) {
  test(`${nested ? "nested" : "app"} Edit validates an optimistic copy and handles its later disappearance`, async (t) => {
    const fixture = setup(t)
    const { platform, settings } = fixture
    platform.data.launchOptions = [
      { id: "a", name: "Original", valueId: nested ? "quality" : "" },
    ]
    await settings.load()
    const { api } = nested
      ? startMachine(t, editor.launchOptionEditorMachine, editor.connect, {
          settings,
          mode: "edit",
          launchOptionId: "a",
        })
      : startMachine(t, appLaunchOptionsMachine, connect, { ...fixture, appId })
    await settle()
    const gate = Promise.withResolvers()
    platform.saveSettings = () => gate.promise
    if (nested) api().duplicateValue("a")
    else api().duplicateOption("a")
    await settle()
    const copy = settings.store.state.launchOptions.find(
      (item) => item.id !== "a",
    )
    const edits = []
    const onEdit = (id) => edits.push(id)
    const menu = nested
      ? renderNestedMenu(api(), copy.id, onEdit)
      : renderList(
          {
            ...api(),
            localItems: api().localItems.filter(
              (row) => row.actionTargetId === copy.id,
            ),
          },
          onEdit,
        ).menu
    menu.onEdit()
    assert.deepEqual(edits, [copy.id])
    const open = startMachine(
      t,
      editor.launchOptionEditorMachine,
      editor.connect,
      {
        settings,
        mode: "edit",
        launchOptionId: copy.id,
        commonOnly: false,
        syncCommonFields: false,
      },
    )
    await settle()
    assert.equal(open.api().data.id, copy.id)
    gate.reject(Error("duplicate failed"))
    await settle()
    menu.onEdit()
    assert.deepEqual(edits, [copy.id])
    assert.equal(open.api().data, undefined)
    assert.match(renderEditor(open.api()).props.children, /no longer available/)
    assert.equal(settings.store.state.launchOptions.length, 1)
  })
}

test("a retained Edit cannot open a different command under the same ID", async (t) => {
  const fixture = setup(t)
  fixture.platform.data.launchOptions = [{ id: "a", on: "--first" }]
  await fixture.settings.load()
  const { api } = startMachine(t, appLaunchOptionsMachine, connect, {
    ...fixture,
    appId,
  })
  await settle()
  const { menu } = renderList(api(), () => assert.fail("stale edit"))
  fixture.platform.data.launchOptions[0].on = "--second"
  await fixture.settings.load()
  menu.onEdit()
})

test("an open individual editor survives a pending deletion that rolls back", async (t) => {
  const { settings, platform } = setup(t)
  platform.data.launchOptions = [{ id: "a", on: "--active" }]
  await settings.load()
  const { api } = startMachine(
    t,
    editor.launchOptionEditorMachine,
    editor.connect,
    {
      settings,
      mode: "edit",
      launchOptionId: "a",
      commonOnly: false,
      syncCommonFields: false,
    },
  )
  await settle()
  const gate = Promise.withResolvers()
  platform.saveSettings = () => gate.promise
  settings.actions.deleteLaunchOption("a")
  await settle()
  assert.match(renderEditor(api()).props.children, /no longer available/)
  gate.reject(Error("disk full"))
  await settle()
  assert.equal(api().data.on, "--active")
  assert.equal(renderEditor(api()).props.children[0].props.api.data.id, "a")
})
