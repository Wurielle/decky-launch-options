import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { compileFunction } from "node:vm"
import ts from "typescript"
import { connectConfirmation } from "launch-options-core/machines/confirmation"
import { setup } from "launch-options-core/testing/core"

function component(name, modules) {
  const file = new URL(`../src/components/${name}.tsx`, import.meta.url)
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

// Each binding has one effect. Exercise its dependency changes and cleanup
// while keeping real service/store instances and connected callbacks.
function fixture(t) {
  const { platform, store, settings, preferences, sync } = setup(t)
  const modals = []
  const toasts = []
  const params = {}
  let context, previous, cleanup
  const modules = {
    react: {
      createContext: () => ({ Provider: "Provider" }),
      useContext: () => context,
      useState: (initial) => [initial, () => {}],
      useMemo: (read) => read(),
      useEffect(effect, deps) {
        if (previous && deps.every((item, i) => Object.is(item, previous[i])))
          return
        cleanup?.()
        previous = deps
        cleanup = effect()
      },
    },
    "react/jsx-runtime": {
      jsx: (type, props) => ({ type, props }),
      jsxs: (type, props) => ({ type, props }),
    },
    "@tanstack/react-store": {
      useStore: (store, select = (state) => state) => select(store.state),
    },
    "@decky/api": { toaster: { toast: (value) => toasts.push(value) } },
    "@decky/ui": {
      useParams: () => params,
      ConfirmModal: "ConfirmModal",
      ModalRoot: "ModalRoot",
      DialogButton: "DialogButton",
      DialogFooter: "DialogFooter",
      showModal({ type, props }, _parent, { fnOnClose }) {
        assert.ok(type === "ConfirmModal" || type === "ModalRoot")
        const modal = {
          props,
          dismiss: fnOnClose,
          closes: 0,
          Close() {
            this.closes++
            fnOnClose()
          },
        }
        modals.push(modal)
        return modal
      },
    },
  }
  const services = {
    settings,
    sync,
    platform,
    store,
    preferences,
    lifecycle: { active: true },
    savePreferences: (update) => preferences.setState(update),
  }
  const { PluginProvider, usePlugin, useConfirmation } = component(
    "plugin-provider",
    modules,
  )
  modules["./plugin-provider"] = { usePlugin }
  function renderProvider() {
    context = PluginProvider({ services, children: "page" })?.props.value
    if (!context) return null
    return usePlugin()
  }
  return {
    services,
    platform,
    store,
    settings,
    preferences,
    sync,
    params,
    modals,
    toasts,
    renderProvider,
    useConfirmation,
    modules,
    unmount: () => cleanup?.(),
  }
}

test("the provider shares the startup load and exposes the same services", async (t) => {
  const f = fixture(t)
  let reads = 0
  const gate = Promise.withResolvers()
  f.platform.loadSettings = () => {
    reads++
    return gate.promise
  }
  const startup = f.settings.load()
  assert.equal(f.renderProvider().loading, true)
  assert.equal(reads, 1)
  gate.resolve({})
  await startup
  const plugin = f.renderProvider()
  assert.equal(plugin.loading, false)
  for (const key of ["settings", "preferences", "sync", "store", "platform"])
    assert.equal(plugin[key], f[key])
  plugin.onNotify({ tone: "info", title: "Test", body: "Ready" })
  plugin.onNotify({ tone: "error", title: "Save failed", body: "Offline" })
  assert.deepEqual(f.toasts, [
    { title: "Test", body: "Ready", duration: 5000, critical: false },
    { title: "Save failed", body: "Offline", duration: 5000, critical: true },
  ])
})

test("retired provider roots cannot load settings or notify alongside a fresh panel", async (t) => {
  const old = fixture(t)
  await old.settings.load()
  const stale = old.renderProvider()
  old.services.lifecycle.active = false
  old.settings.dispose()
  let reads = 0
  old.settings.load = async () => {
    reads++
    throw Error("stale")
  }
  const fresh = fixture(t)
  assert.equal(old.renderProvider(), null)
  stale.onNotify({
    tone: "error",
    title: "Failed to load settings",
    body: "stale",
  })
  fresh.renderProvider()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fresh.renderProvider().loading, false)
  assert.equal(reads, 0)
  assert.deepEqual(old.toasts, [])
  assert.deepEqual(fresh.toasts, [])
})

for (const retired of [
  "before mount",
  "during load",
  "during retry",
  "never",
]) {
  test(`persistent settings errors with provider retirement ${retired}`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const f = fixture(t)
    let reads = 0
    f.settings.load = async () => {
      reads++
      throw Error("backend unavailable")
    }
    const retire = () => {
      f.services.lifecycle.active = false
      f.settings.dispose()
    }
    if (retired === "before mount") retire()
    f.renderProvider()
    if (retired === "during load") retire()
    await new Promise((resolve) => setImmediate(resolve))
    if (retired === "during retry") retire()
    for (const ms of [500, 1000, 2000]) {
      t.mock.timers.tick(ms)
      await new Promise((resolve) => setImmediate(resolve))
    }
    assert.equal(
      reads,
      retired === "never" ? 4 : retired === "before mount" ? 0 : 1,
    )
    assert.deepEqual(
      f.toasts,
      retired === "never"
        ? [
            {
              title: "Failed to load settings",
              body: "backend unavailable",
              duration: 5000,
              critical: true,
            },
          ]
        : [],
    )
    f.unmount()
  })
}

test("a standalone provider retries a failed startup settings load", async (t) => {
  const { platform, settings, renderProvider } = fixture(t)
  let reads = 0
  platform.loadSettings = async () => {
    if (++reads === 1) throw Error("backend starting")
    return {}
  }
  await assert.rejects(settings.load(), /backend starting/)
  assert.equal(renderProvider().loading, true)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(reads, 2)
  assert.equal(renderProvider().loading, false)
})

test("a mounted provider recovers from a transient failure without a second root", async (t) => {
  const { platform, renderProvider, toasts, unmount } = fixture(t)
  let reads = 0
  t.mock.timers.enable({ apis: ["setTimeout"] })
  platform.loadSettings = async () => {
    if (++reads === 1) throw Error("starting")
    return {}
  }
  assert.equal(renderProvider().loading, true)
  await new Promise((resolve) => setImmediate(resolve))
  t.mock.timers.tick(500)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(reads, 2)
  assert.equal(renderProvider().loading, false)
  assert.deepEqual(toasts, [])
  unmount()
})

test("settings controls persist the provider's preferences and adapter scopes", async (t) => {
  const { platform, settings, renderProvider, modules } = fixture(t)
  await settings.load()
  renderProvider()
  const { PluginSettings } = component("plugin-settings", modules)
  const [tab, sort, scopes, hierarchy, commands] =
    PluginSettings().props.children
  const field = (row) => row.props.children.props
  const homeTab = field(tab).children.props
  const dropdown = field(sort).children.props
  assert.equal(field(tab).label, "Home tab")
  assert.equal(field(sort).label, "Sort launch options")
  assert.deepEqual(homeTab.rgOptions, [
    { data: "local", label: "Local" },
    { data: "active", label: "Active" },
  ])
  assert.equal(homeTab.selectedOption, "local")
  assert.equal(platform.preferences.saved, undefined)
  homeTab.onChange(homeTab.rgOptions[1])
  assert.equal(platform.preferences.saved.defaultTab, "active")
  assert.equal(dropdown.selectedOption, "global-active")
  assert.deepEqual(
    scopes.map((row) => field(row).label),
    ["Games", "Other"],
  )
  assert.equal(field(scopes[1]).checked, false)
  dropdown.onChange({ data: "local-active" })
  field(scopes[1]).onChange(true)
  field(hierarchy).onChange(false)
  field(commands).onChange(false)
  assert.deepEqual(platform.preferences.saved, {
    autoManageByScope: { games: true, other: true },
    useHierarchy: false,
    showCommands: false,
    defaultTab: "active",
    launchOptionSort: "local-active",
  })
})

test("a failed preference save keeps the home tab unchanged and shows a critical toast", async (t) => {
  const { platform, settings, renderProvider, modules, toasts } = fixture(t)
  await settings.load()
  renderProvider()
  platform.preferences.save = () => {
    throw new Error("quota")
  }
  const { PluginSettings } = component("plugin-settings", modules)
  const tab = () =>
    PluginSettings().props.children[0].props.children.props.children.props
  assert.equal(tab().selectedOption, "local")
  tab().onChange({ data: "active" })
  assert.equal(tab().selectedOption, "local")
  assert.deepEqual(toasts, [
    {
      title: "Unable to save plugin preferences",
      body: "Your plugin preferences could not be saved.",
      duration: 5000,
      critical: true,
    },
  ])
})

test("management switches wait for verified settings while display switches stay editable", async (t) => {
  const { settings, renderProvider, modules } = fixture(t)
  const { PluginSettings } = component("plugin-settings", modules)
  renderProvider()
  const [, , scopes, hierarchy, commands] = PluginSettings().props.children
  for (const row of scopes)
    assert.equal(row.props.children.props.disabled, true)
  for (const row of [hierarchy, commands])
    assert.ok(!row.props.children.props.disabled)
  await settings.load()
  renderProvider()
  for (const row of PluginSettings().props.children[2])
    assert.equal(row.props.children.props.disabled, false)
})

test("settings hide all scope toggles when the store cannot auto-manage", async (t) => {
  const { store, settings, renderProvider, modules } = fixture(t)
  await settings.load()
  store.capabilities.autoManage = false
  renderProvider()
  const { PluginSettings } = component("plugin-settings", modules)
  const rows = PluginSettings().props.children.flat().filter(Boolean)
  assert.deepEqual(
    rows.map((row) => row.props.children.props.label),
    [
      "Home tab",
      "Sort launch options",
      "Enable hierarchy display",
      "Show commands",
    ],
  )
})

const dialog = {
  title: "Delete?",
  description: "Remove this item",
  okText: "Delete",
  cancelText: "Keep",
}

test("rerenders retain one dialog, and stale Decky callbacks cannot answer a replacement", (t) => {
  const { useConfirmation, modals, unmount } = fixture(t)
  const events = []
  const connect = (id) => connectConfirmation(id, (event) => events.push(event))
  useConfirmation(connect(0), null)
  assert.equal(modals.length, 0)
  useConfirmation(connect(1), dialog)
  useConfirmation(connect(1), { ...dialog })
  assert.equal(modals.length, 1)
  const [first] = modals
  assert.equal(first.props.strTitle, dialog.title)
  assert.equal(first.props.strDescription, dialog.description)
  assert.equal(first.props.strOKButtonText, "Delete")
  assert.equal(first.props.strCancelButtonText, "Keep")
  useConfirmation(connect(2), dialog)
  assert.equal(first.closes, 1)
  first.props.onOK()
  first.props.onCancel()
  first.dismiss()
  assert.deepEqual(events, [])
  const second = modals[1]
  second.props.onOK()
  second.props.onCancel()
  unmount()
  assert.equal(second.closes, 1)
  assert.deepEqual(events, [{ type: "CONFIRM", confirmationId: 2 }])
})

test("cancel and host dismissal each cancel once, cleanup never cancels a later request", (t) => {
  const { useConfirmation, modals, unmount } = fixture(t)
  const events = []
  const connect = (id) => connectConfirmation(id, (event) => events.push(event))
  useConfirmation(connect(1), dialog)
  modals[0].props.onCancel()
  assert.equal(modals[0].closes, 1)
  useConfirmation(connect(2), dialog)
  modals[1].dismiss()
  modals[1].props.onOK()
  assert.equal(modals[1].closes, 0)
  useConfirmation(connect(3), dialog)
  useConfirmation(connect(3), null)
  assert.equal(modals[2].closes, 1)
  useConfirmation(connect(4), dialog)
  unmount()
  assert.equal(modals[3].closes, 1)
  modals[3].props.onOK()
  assert.deepEqual(events, [
    { type: "CANCEL", confirmationId: 1 },
    { type: "CANCEL", confirmationId: 2 },
  ])
})

test("selection reset focuses Cancel and only an explicit Reset confirms once", (t) => {
  const { useConfirmation, modals } = fixture(t)
  const events = []
  for (const [id, action] of [
    "cancel",
    "back",
    "escape",
    "dismiss",
    "reset",
  ].entries()) {
    useConfirmation(
      connectConfirmation(id, (event) => events.push(event)),
      {
        title: "Reset launch options selection",
        description:
          "Do you want to reset the launch options selection for this app?",
        okText: "Reset",
        cancelFirst: true,
      },
    )
    const modal = modals[id]
    const [header, body, footer] = modal.props.children
    assert.equal(header.props.children, "Reset launch options selection")
    assert.equal(
      body.props.children,
      "Do you want to reset the launch options selection for this app?",
    )
    const [cancel, reset] = footer.props.children
    assert.equal(cancel.props.children, "Cancel")
    assert.equal(reset.props.children, "Reset")
    const focus = t.mock.fn()
    cancel.props.ref({ focus })
    assert.equal(focus.mock.callCount(), 1)
    if (action === "back") modal.props.onCancel()
    if (action === "escape") modal.props.onEscKeypress()
    if (action === "dismiss") modal.dismiss()
    if (action === "cancel") cancel.props.onClick()
    if (action === "reset") reset.props.onClick()
    reset.props.onClick()
    modal.dismiss()
    assert.equal(events.length, id + 1)
    assert.deepEqual(events[id], {
      type: action === "reset" ? "CONFIRM" : "CANCEL",
      confirmationId: id,
    })
  }
})

test("the Steam patch passes the selected app or current library route to sync", (t) => {
  const { services, sync, params, platform, modules } = fixture(t)
  platform.observeInfo = (notify) => notify({})
  const ids = []
  sync.autoApplyIfEligible = async (id) => ids.push(id)
  const { ApplyLaunchOptions } = component("apply-launch-options", modules)
  ApplyLaunchOptions({ services })
  params.appid = "620"
  ApplyLaunchOptions({ services })
  ApplyLaunchOptions({ services })
  assert.equal(
    ApplyLaunchOptions({ services, appid: 42, children: "menu" }),
    "menu",
  )
  assert.deepEqual(ids, ["620", "42"])
})

test("the Steam patch reports an automatic Apply backup failure", async (t) => {
  const { services, sync, platform, modules, toasts } = fixture(t)
  platform.observeInfo = (notify) => notify({})
  sync.autoApplyIfEligible = async () => {
    throw Error("Cannot access ~/.dlo: Permission denied")
  }
  const { ApplyLaunchOptions } = component("apply-launch-options", modules)
  ApplyLaunchOptions({ services, appid: 42 })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(toasts, [
    {
      title: "Failed to apply DLO command",
      body: "Cannot access ~/.dlo: Permission denied",
      duration: 5000,
      critical: true,
    },
  ])
})

test("a retired patch ignores automatic Apply errors and late mounts", async (t) => {
  const { services, sync, platform, modules, toasts } = fixture(t)
  platform.observeInfo = (notify) => notify({})
  const pending = Promise.withResolvers()
  let calls = 0
  sync.autoApplyIfEligible = () => {
    calls++
    return pending.promise
  }
  const { ApplyLaunchOptions } = component("apply-launch-options", modules)
  ApplyLaunchOptions({ appid: 42, services })
  services.lifecycle.active = false
  ApplyLaunchOptions({ appid: 620, services })
  pending.reject(Error("late failure"))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls, 1)
  assert.deepEqual(toasts, [])
})

test("metadata recovery only triggers auto-apply for the still-mounted app", (t) => {
  const { services, sync, platform, modules, unmount } = fixture(t)
  const listeners = new Set()
  platform.observeInfo = (notify) => {
    listeners.add(notify)
    return () => listeners.delete(notify)
  }
  const ids = []
  sync.autoApplyIfEligible = async (id) => ids.push(id)
  const { ApplyLaunchOptions } = component("apply-launch-options", modules)
  ApplyLaunchOptions({ services, appid: 42 })
  ApplyLaunchOptions({ services, appid: 620 })
  assert.deepEqual(ids, [])
  for (const notify of listeners) notify({})
  assert.deepEqual(ids, ["620"])
  unmount()
  assert.equal(listeners.size, 0)
})
