import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { compileFunction } from "node:vm"
import ts from "typescript"
import * as machines from "launch-options-core/machines"
import { managerItemKey, routes } from "launch-options-core/shared"
import { setup } from "launch-options-core/testing/core"
import { settle, startMachine } from "launch-options-core/testing/machine"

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

// Keep the page's hook instances across renders. The keyed sidebar's contents
// must be able to remount with no local state after each optimistic list change.
function manager(t, settings, stem, page) {
  const pageServices = new Map()
  const childServices = new Map()
  let services, previousKey
  const jsx = (type, props, key) => ({ type, props, key })
  const provider = { usePlugin: () => ({ settings }) }
  const modules = {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-icons/fa": {},
    "@decky/ui": {},
    "@zag-js/react": {
      useMachine(machine, props) {
        if (!services.has(machine)) {
          const { actor } = startMachine(
            t,
            machine,
            (service) => service,
            props,
          )
          services.set(machine, actor.service)
        }
        return services.get(machine)
      },
    },
    "launch-options-core/machines": machines,
    "launch-options-core/shared": { managerItemKey, routes },
    "./plugin-provider": provider,
    "../../../components/plugin-provider": provider,
    [`./${stem}-fields`]: {},
    [`../../../components/update-${stem}-form`]: {},
  }
  modules[`../../../components/create-${stem}-form`] = component(
    `components/create-${stem}-form`,
    modules,
  )
  const Page = component(`teams/${stem}s/views/index`, modules)[page]
  return () => {
    services = pageServices
    const sidebar = Page()
    if (previousKey !== sidebar.key) {
      childServices.clear()
      previousKey = sidebar.key
    }
    services = childServices
    const content = sidebar.props.pages[0].content.props.children
    const form = content.type(content.props)
    const [fields, button] = form.props.children
    return {
      key: sidebar.key,
      sidebar: sidebar.props,
      fields: fields.props.api?.data ?? fields.props.data,
      change: fields.props.api?.setField ?? fields.props.onChange,
      submit: button.props.onClick,
      disabled: button.props.disabled,
    }
  }
}

for (const [stem, page, collection] of [
  ["launch-option", "LaunchOptionsPage", "launchOptions"],
  [
    "environment-variable-merge",
    "EnvironmentVariableMergesPage",
    "environmentVariableMerges",
  ],
]) {
  test(`${page} separates imported IDs from Create and falls back on removal`, async (t) => {
    const { platform, settings } = setup(t)
    const ids = [
      "new",
      "new-" + stem,
      "a/b",
      "a%2Fb",
      "item-new",
      "123",
      123,
      undefined,
      "汉字|?#",
      "__proto__",
    ]
    platform.data[collection] = ids.map((id) => ({
      id,
      name: typeof id === "string" ? id : typeof id,
    }))
    await settings.load()
    const render = manager(t, settings, stem, page)
    const { sidebar } = render()
    const [create, imported] = sidebar.pages
    assert.equal(sidebar.page, create.route)
    assert.equal(
      new Set(sidebar.pages.map((item) => item.route)).size,
      ids.length + 1,
    )
    assert.equal(
      new Set(sidebar.pages.map((item) => item.identifier)).size,
      ids.length + 1,
    )
    for (const item of sidebar.pages.slice(1)) {
      sidebar.onPageRequested(item.route)
      await settle()
      assert.equal(render().sidebar.page, item.route)
      const expected = settings
        .persisted()
        [collection].find((entry) => entry.name === item.title)
      assert.equal(item.content.props.children.props.id, expected.id)
    }
    sidebar.onPageRequested(create.route)
    await settle()
    assert.equal(render().sidebar.page, create.route)
    sidebar.onPageRequested(imported.route)
    await settle()
    assert.equal(render().sidebar.page, imported.route)
    if (collection === "launchOptions")
      settings.actions.deleteLaunchOption("new")
    else settings.actions.deleteEnvironmentVariableMerge("new")
    await settings.flush()
    assert.equal(render().sidebar.page, create.route)
  })

  for (const edited of [false, true]) {
    test(`${page} ${edited ? "preserves later edits" : "clears the submitted draft"} when a timed-out create lands`, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] })
      const { platform, settings } = setup(t)
      await settings.load()
      const render = manager(t, settings, stem, page)
      const save = platform.saveSettings.bind(platform)
      const gate = Promise.withResolvers()
      platform.saveSettings = async (data) => {
        await gate.promise
        await save(data)
      }
      const initial = render()
      initial.change("name", "First")
      initial.submit()
      await settle()
      t.mock.timers.tick(5000)
      await settle()
      const retry = render()
      assert.equal(retry.disabled, false)
      assert.equal(retry.fields.name, "First")
      assert.equal(retry.fields.id, initial.fields.id)
      if (edited) {
        retry.change("name", "Second")
        await settle()
      }
      gate.resolve()
      await settle()
      const next = render()
      assert.deepEqual(platform.data[collection], [retry.fields])
      assert.notEqual(next.fields.id, retry.fields.id)
      assert.equal(next.fields.name, edited ? "Second" : "")
      if (!edited) next.change("name", "Second")
      next.submit()
      await settle()
      assert.deepEqual(
        platform.data[collection].map(({ id, name }) => [id, name]),
        [
          [next.fields.id, "Second"],
          [retry.fields.id, "First"],
        ],
      )
    })
  }

  test(`${page} keeps the submitted draft across optimistic remount and rollback`, async (t) => {
    const { platform, settings } = setup(t)
    await settings.load()
    const render = manager(t, settings, stem, page)
    const save = platform.saveSettings
    const gate = Promise.withResolvers()
    platform.saveSettings = () => gate.promise
    const initial = render()
    initial.change("name", "Retry me")
    initial.submit()
    await settle()
    const pending = render()
    assert.notEqual(pending.key, initial.key)
    assert.equal(pending.disabled, true)
    assert.equal(pending.fields.name, "Retry me")
    pending.change("name", "Ignored during save")
    pending.submit()
    await settle()
    assert.equal(settings.store.state[collection].length, 1)
    platform.saveSettings = save
    gate.reject(Error("disk full"))
    await settle()
    const retry = render()
    assert.equal(retry.key, initial.key)
    assert.equal(retry.disabled, false)
    assert.deepEqual(retry.fields, pending.fields)
    retry.submit()
    await settle()
    assert.deepEqual(platform.data[collection], [pending.fields])
    assert.notEqual(render().fields.id, pending.fields.id)
  })
}
