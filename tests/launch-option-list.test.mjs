import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { compileFunction } from "node:vm"
import ts from "typescript"
import {
  appLaunchOptionsMachine,
  connect,
} from "../src/core/machines/app-launch-options.ts"
import { appId, setup } from "./core-fixture.mjs"
import { settle, startMachine } from "./machine-fixture.mjs"

// Inspect the exact props passed to Decky and the independently hosted menu.
function renderList(api, onEdit) {
  const file = new URL(
    "../src/teams/launch-options/components/launch-option-list.tsx",
    import.meta.url,
  )
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  })
  const elements = {}
  const jsx = (type, props) => (elements[type] = props)
  const modules = {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "@decky/ui": { Dropdown: "dropdown" },
    "../../../components/launch-option-focus": {},
    "../../../components/launch-option-action-button": {
      LaunchOptionActionButton: "menu",
    },
  }
  const exports = {}
  compileFunction(outputText, ["exports", "require"])(
    exports,
    (id) => modules[id],
  )
  exports.LaunchOptionList({
    api,
    items: api.localItems,
    onFocusTarget() {},
    onEdit,
  })
  return elements
}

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
