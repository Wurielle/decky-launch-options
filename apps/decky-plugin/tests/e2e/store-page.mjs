import assert from "node:assert/strict"
import { QueryObserver, onlineManager } from "@tanstack/query-core"
import { createSettingsService } from "launch-options-core/settings-service"
import { importRecipeEventType } from "launch-options-core/shared"
import { settle } from "launch-options-core/testing/machine"
import { boundaries, harness } from "../preset-ui-fixture.mjs"
import { dataURL, sourceModule } from "../source-module.mjs"

const provider = dataURL(`
  export const PluginProvider="PluginProvider", useConfirmation=()=>{};
  export const usePlugin=()=>globalThis.__presetUI.plugin;
`)
const host = {
  ...boundaries,
  "./plugin-provider": provider,
  "../../components/plugin-provider": provider,
  "../../../components/plugin-provider": provider,
  "@tanstack/react-store": dataURL("export const useStore=store=>store.state;"),
  "../../stores": dataURL(`
    export const presetPersistence={get ready(){return globalThis.__presetUI.persistence.ready}};
  `),
}

const cache = new Map()
const load = async (path) =>
  import(await sourceModule("src/" + path, host, cache))
const { AppPresets } = await load("teams/app-presets/app-presets.tsx")
const { RecipeStorePage } = await load("teams/recipe-store/views/index.tsx")
const { importRecipe } = await load("components/batch-add-launch-options.tsx")
const { createPresetPersistence, presetPersistenceKey } = await load(
  "queries/preset-persistence.ts",
)
export const { defaultRecipeStore } = await load("teams/recipe-store/store.ts")

export function click(tree, label) {
  const control = tree.find(
    (node) =>
      node?.props?.onClick &&
      (node.props["aria-label"] ?? node.props.children) === label,
  )
  assert.ok(control, label)
  assert.ok(!control.props.disabled, label)
  control.props.onClick({ currentTarget: {} })
}

export async function storePage(t, settings, fetcher) {
  const values = new Map()
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  }
  const window = Object.assign(new EventTarget(), {
    setTimeout: queueMicrotask,
    clearTimeout() {},
  })
  window.addEventListener(importRecipeEventType, (event) =>
    importRecipe(event.detail),
  )
  const online = onlineManager.isOnline()
  const original = ["window", "localStorage", "__presetUI"].map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ])
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  })
  globalThis.window = window
  let f, page
  const observers = new Map()
  function closePage() {
    if (page) f.unmount(page)
    page = undefined
    for (const observer of observers.values()) observer.destroy()
    observers.clear()
  }
  function stop() {
    closePage()
    f.persistence.stop()
    settings.queryClient.clear()
  }
  t.after(() => {
    stop()
    onlineManager.setOnline(online)
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })

  async function start() {
    f = harness()
    f.fetcher = fetcher
    f.plugin = {
      settings,
      loading: false,
      store: { toProfileKey: (id) => id },
      onNotify: (notice) => assert.notEqual(notice.tone, "error", notice.body),
    }
    // Let TanStack decide when to fetch, pause offline, and rebind cached data.
    f.query = (options, client) => {
      const key = JSON.stringify(options.queryKey)
      let observer = observers.get(key)
      if (!observer) {
        observer = new QueryObserver(client, options)
        observers.set(key, observer)
        observer.subscribe(() => {})
      } else observer.setOptions(options)
      return observer.getCurrentResult()
    }
    f.persistence = createPresetPersistence(settings.queryClient, storage)
    await f.persistence.start()
  }
  await start()

  const render = (element = page) => f.render(element)
  async function presets(appid) {
    closePage()
    page = { type: AppPresets, props: { appid } }
    render()
    await settle() // restoration gate
    render()
    await settle() // fixture discovery
    return render()
  }
  function menu(tree, label, action) {
    click(tree, label)
    const item = f
      .render(f.menus.at(-1).element)
      .find(
        (node) => node?.type === "MenuItem" && node.props.children === action,
      )
    assert.ok(item, action)
    item.props.onSelected()
  }
  async function stores() {
    menu(render(), "Preset actions", "Open recipe store")
    assert.equal(f.navigations.at(-1), "/launch-options-store/stores")
    closePage()
    page = { type: RecipeStorePage, props: { initialTab: "stores" } }
    render()
    await settle()
    return tabs()
  }
  const tabs = () => render().find((node) => node?.type === "Tabs").props
  async function tab(title) {
    const { tabs: entries, onShowTab } = tabs()
    const target = entries.find((entry) => entry.title === title)
    assert.ok(target, title)
    onShowTab(target.id)
    await settle()
    const current = tabs()
    assert.equal(current.activeTab, target.id)
    const { content } = current.tabs.find((entry) => entry.id === target.id)
    f.render(content)
    await settle()
    return f.render(content)
  }
  const modal = () => f.render(f.modals.at(-1).element)
  async function approve(label) {
    const dialog = f.modals.at(-1)
    click(modal(), label)
    await settle()
    await settings.flush()
    await settle()
    assert.equal(f.modals.at(-1), dialog, "no additional import dialog")
    assert.equal(dialog.closed, true, label)
    f.unmount(dialog.element.props.children)
  }
  return {
    presets,
    stores,
    tab,
    menu,
    modal,
    approve,
    render,
    async restartOffline(platform) {
      await f.persistence.save()
      // The async persister can coalesce saves into a queued write.
      await t.waitFor(() => {
        const saved = JSON.parse(storage.getItem(presetPersistenceKey))
        assert.ok(
          saved?.clientState.queries.some(
            (query) =>
              query.queryKey[2] === "*" && query.state.data.presets.length,
          ),
        )
      })
      stop()
      settings.dispose()
      onlineManager.setOnline(false)
      settings = createSettingsService(platform)
      t.after(() => settings.dispose())
      await settings.load()
      await start()
      return settings
    },
  }
}
