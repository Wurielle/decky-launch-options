import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { compileFunction } from "node:vm"
import ts from "typescript"
import { copyCommand } from "launch-options-core/clipboard"

const file = new URL("../src/components/content.tsx", import.meta.url)
const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
})

test("quick access hides unsupported Copy and disables it only while waiting for metadata", async () => {
  const store = { capabilities: { copyCommand: false } }
  const copied = []
  const notices = []
  const platform = { copyToClipboard: async (text) => copied.push(text) }
  const buttons = new Map()
  const jsx = (type, props) => {
    if (type === "ButtonItem") buttons.set(props.children, props)
    return { type, props }
  }
  let command = null
  const modules = {
    "@decky/ui": { ButtonItem: "ButtonItem" },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    react: {
      useRef: () => ({}),
      useState: () => [command, () => {}],
      useEffect() {},
      useLayoutEffect() {},
    },
    "launch-options-core/clipboard": { copyCommand },
    "./plugin-provider": {
      usePlugin: () => ({
        store,
        platform,
        onNotify: (notice) => notices.push(notice),
      }),
    },
  }
  const exports = {}
  compileFunction(outputText, ["exports", "require"])(
    exports,
    (id) => modules[id] ?? {},
  )
  function render() {
    buttons.clear()
    exports.Content()
    assert.ok(buttons.has("Manage launch options"))
    return buttons.get("Copy DLO command")
  }

  assert.equal(render(), undefined)
  store.capabilities.copyCommand = true
  assert.equal(render().disabled, true)
  command = "launcher %command%"
  const button = render()
  assert.equal(button.disabled, false)
  button.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(copied, [command])
  assert.equal(notices.at(-1).tone, "success")
  delete platform.copyToClipboard
  assert.equal(render(), undefined)
  button.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(copied, [command])
  assert.equal(notices.at(-1).tone, "error")
})
