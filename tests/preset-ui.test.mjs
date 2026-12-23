import { VanillaMachine } from "@zag-js/vanilla"
import { createSettingsService } from "../src/core/settings-service.ts"
import { presetActions } from "./preset-actions-fixture.mjs"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { dataURL, sourceModule } from "./source-module.mjs"

const jsx = dataURL(
  `export const Fragment='Fragment'; export const jsx=(type,props,key)=>({type,props,key}); export const jsxs=jsx;`,
)
const react = dataURL(
  `export const useState=init=>globalThis.__presetUI.useState(init); export const useRef=init=>globalThis.__presetUI.useRef(init); export const useEffect=(fn,deps)=>globalThis.__presetUI.useEffect(fn,deps); export const useMemo=fn=>fn(); export const useCallback=fn=>fn;`,
)
const ui = dataURL(
  `export const ButtonItem='ButtonItem', DialogBody='DialogBody', DialogButton='DialogButton', DialogButtonPrimary='DialogButtonPrimary', DialogFooter='DialogFooter', DialogHeader='DialogHeader', Field='Field', Focusable='Focusable', ModalRoot='ModalRoot', PanelSectionRow='PanelSectionRow', SteamSpinner='SteamSpinner', ConfirmModal='ConfirmModal', Menu='Menu', MenuItem='MenuItem'; export const Navigation={Navigate:path=>globalThis.__presetUI.navigations.push(path)}; export function showContextMenu(element){const menu={element,hidden:false,Hide(){this.hidden=true}};globalThis.__presetUI.menus.push(menu);return menu;} export function showModal(element){const modal={element,closed:false,Close(){this.closed=true}}; globalThis.__presetUI.modals.push(modal); return modal;}`,
)
const boundaries = {
  react,
  "react/jsx-runtime": jsx,
  "@decky/ui": ui,
  "@decky/api": dataURL(
    `export const fetchNoCors=(url)=>globalThis.__presetUI.fetcher(url); export const toaster={toast:data=>globalThis.__presetUI.notifications.push(data)};`,
  ),
  "./use-preset-settings": dataURL(
    `export const usePresetSettings=()=>({...globalThis.__presetUI.actions,toProfileKey:id=>id,onNotify:(n)=>globalThis.__presetUI.notifications.push(n)});`,
  ),
  "../../components/plugin-provider": dataURL(
    `export const PluginProvider='PluginProvider';`,
  ),
  "./plugin-provider": dataURL(`
    export const PluginProvider="PluginProvider";
    export const usePlugin=()=>({settings:{
      persisted:()=>globalThis.__presetUI.settings,
      committedSettings: () => undefined,
      lateCommit: () => undefined,
      store:{get state(){return globalThis.__presetUI.settings},subscribe:()=>()=>{}}
    }});
    export const useConfirmation=()=>{};
  `),
  "../core/machines": import.meta.resolve("../src/core/machines/index.ts"),
  "@zag-js/react": dataURL(
    `export const useMachine=(machine,props)=>globalThis.__presetUI.useMachine(machine,props);`,
  ),
  "@tanstack/react-query": dataURL(
    `export const useQueries=({queries})=>queries.map(options=>globalThis.__presetUI.query(options)); export const useQuery=options=>globalThis.__presetUI.query(options);`,
  ),
  "../../stores": dataURL(
    `export const presetPersistence={ready:Promise.resolve()};`,
  ),
  "../../queries/preset-persistence": dataURL(
    `export const presetRestorationKey=["preset-persistence-ready"];`,
  ),
  "./modal-scroll-content": dataURL(
    `export const ModalScrollContent='ModalScrollContent';`,
  ),
  "../../components/modal-scroll-content": dataURL(
    `export const ModalScrollContent='ModalScrollContent';`,
  ),
  "react-icons/fa": dataURL(
    `export const FaGlobe='FaGlobe', FaCheckCircle='FaCheckCircle', FaEllipsisV='FaEllipsisV';`,
  ),
  "../../components/launch-option-focus": dataURL(
    `export const LaunchOptionFocusList='LaunchOptionFocusList', LaunchOptionControls='LaunchOptionControls', LaunchOptionControl='LaunchOptionControl';`,
  ),
}

function harness(settings, catalogs = new Map()) {
  const cells = new WeakMap()
  let current, cursor
  const fixture = {
    modals: [],
    menus: [],
    navigations: [],
    notifications: [],
    writes: [],
    settings,
    catalogs,
    useState(init) {
      const i = cursor++
      current[i] ??= { value: typeof init === "function" ? init() : init }
      const cell = current[i]
      return [
        cell.value,
        (value) => {
          cell.value = typeof value === "function" ? value(cell.value) : value
        },
      ]
    },
    useRef(init) {
      const i = cursor++
      return (current[i] ??= { current: init })
    },
    useEffect(fn, deps) {
      const i = cursor++
      if (!current[i]) current[i] = { cleanup: fn(), deps }
    },
    useMachine(machine, props) {
      const i = cursor++
      if (!current[i]) {
        const actor = new VanillaMachine(machine, props)
        actor.start()
        current[i] = { actor, cleanup: () => actor.stop() }
      }
      return current[i].actor.service
    },
    query(options) {
      if (options.queryKey[0] === "preset-persistence-ready")
        return {
          data: true,
          isPending: fixture.restoring ?? false,
          isFetching: false,
        }
      const result = fixture.queryResult?.(options) ?? {
        data: catalogs.get(JSON.stringify(options.queryKey)),
        isPending: false,
        isFetching: false,
        refetch: async () => {},
      }
      if (options.queryKey[0] !== "app-presets" || !result.data) return result
      return {
        ...result,
        data: {
          ...result.data,
          presets: result.data.presets.filter(
            (preset) =>
              !preset.sourceAppid || preset.sourceAppid === options.queryKey[2],
          ),
        },
      }
    },
    render(element) {
      if (Array.isArray(element)) return element.flatMap(fixture.render)
      if (!element || typeof element !== "object") return [element]
      if (typeof element.type === "function") {
        const previous = current,
          oldCursor = cursor
        current = cells.get(element.props) ?? []
        cells.set(element.props, current)
        cursor = 0
        const tree = element.type(element.props)
        current = previous
        cursor = oldCursor
        return fixture.render(tree)
      }
      return [
        element,
        ...fixture.render(element.props.children),
        ...fixture.render(element.props.description),
        ...fixture.render(element.props.label),
        ...fixture.render(element.props.icon),
      ]
    },
    unmount(element) {
      for (const cell of cells.get(element.props) ?? []) cell?.cleanup?.()
    },
  }
  fixture.render = fixture.render.bind(fixture)
  globalThis.__presetUI = fixture
  return fixture
}
test("preset authors appear in both views, only Wurielle has a verified badge, and notes follow the description", async () => {
  const { AppPresets, PresetDialog } = await import(
    await sourceModule("src/teams/app-presets/app-presets.tsx", boundaries)
  )
  const { parsePreset } = await import(
    await sourceModule("src/teams/app-presets/model.ts")
  )
  const store = {
    url: "https://fixture.test/store.json",
    store: {
      name: "Store",
      description: "",
      type: "github",
      github: { repository: "example/store", branch: "main" },
    },
  }
  const data = {
    id: "official",
    name: "Official",
    author: "Wurielle",
    description: "Preset description",
    notes: ["First usage note", "Second usage note"],
    launchOptions: [{ recipeId: "renderer", launchOptionId: "install" }],
  }
  const official = parsePreset(data, "official.json", store, "42")
  const community = parsePreset(
    {
      ...data,
      id: "community",
      name: "Community",
      author: "AnotherUser",
      notes: [],
    },
    "community.json",
    store,
    "42",
  )
  const f = harness({
    profiles: {},
    launchOptions: [],
    environmentVariableMerges: [],
  })
  f.actions = { settings: f.settings, loading: false }
  const previousStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (key) =>
      key.endsWith("default-removed") ? "true" : JSON.stringify([store]),
  }
  f.queryResult = (options) =>
    options.queryKey[0] === "app-presets"
      ? {
          data: { presets: [official, community], errors: [] },
          isFetching: false,
          isPending: false,
        }
      : { data: [], isFetching: false }
  const badges = (tree) =>
    tree.filter((node) => node?.props?.["aria-label"] === "Verified author")
  try {
    const list = f.render({ type: AppPresets, props: { appid: "42" } })
    assert.ok(list.includes("Wurielle"))
    assert.ok(list.includes("AnotherUser"))
    assert.equal(badges(list).length, 1)
    assert.ok(list.indexOf("Preset description") < list.indexOf("Wurielle"))
    assert.ok(list.indexOf(badges(list)[0]) < list.indexOf("Wurielle"))
    assert.equal(list.includes("First usage note"), false)
    for (const preset of [official, community]) {
      const tree = f.render({
        type: PresetDialog,
        props: { preset, signal: new AbortController().signal, onClose() {} },
      })
      assert.ok(tree.includes(preset.author))
      assert.equal(badges(tree).length, preset === official ? 1 : 0)
      const header = tree.find((node) => node?.type === "DialogHeader")
      const title = f.render(header)
      assert.ok(title.includes(preset.author))
      assert.ok(title.indexOf(preset.name) < title.indexOf(preset.author))
      assert.ok(tree.includes("Launch options:"))
      if (preset === official) {
        assert.ok(tree.indexOf(badges(tree)[0]) < tree.indexOf("Wurielle"))
        assert.ok(tree.indexOf("Notes:") < tree.indexOf("First usage note"))
        assert.ok(tree.indexOf("Launch options:") < tree.indexOf("install"))
        assert.ok(
          tree.indexOf("Preset description") < tree.indexOf("First usage note"),
        )
        assert.ok(
          tree.indexOf("First usage note") < tree.indexOf("Second usage note"),
        )
        assert.ok(tree.indexOf("Second usage note") < tree.indexOf("install"))
        assert.ok(
          tree.some((node) => node?.props?.["aria-label"] === "Preset notes"),
        )
      } else {
        assert.equal(tree.includes("Notes:"), false)
        assert.equal(
          tree.some((node) => node?.props?.["aria-label"] === "Preset notes"),
          false,
        )
      }
    }
    const empty = f.render({
      type: PresetDialog,
      props: {
        preset: { ...community, launchOptions: [] },
        signal: new AbortController().signal,
        onClose() {},
      },
    })
    assert.equal(empty.includes("Launch options:"), false)
    assert.equal(
      empty.some(
        (node) => node?.props?.["aria-label"] === "Preset launch options",
      ),
      false,
    )
  } finally {
    globalThis.localStorage = previousStorage
  }
})

test("preset dividers separate game and global presets without changing store order or showing empty groups", async () => {
  const { AppPresets } = await import(
    await sourceModule("src/teams/app-presets/app-presets.tsx", boundaries)
  )
  const { parsePreset, storeKey } = await import(
    await sourceModule("src/teams/app-presets/model.ts")
  )
  const stores = ["Second", "First"].map((name) => ({
    url: `https://fixture.test/${name}.json`,
    store: {
      name,
      description: "",
      type: "github",
      github: { repository: `example/${name}`, branch: "main" },
    },
  }))
  const preset = (store, name, sourceAppid) =>
    parsePreset(
      {
        id: name,
        name,
        author: "Example",
        description: "",
        launchOptions: [{ recipeId: "renderer", launchOptionId: "install" }],
      },
      `${name}.json`,
      store,
      "42",
      sourceAppid,
    )
  const f = harness({
    profiles: {},
    launchOptions: [],
    environmentVariableMerges: [],
  })
  f.actions = { settings: f.settings, loading: false }
  const catalogs = new Map(
    stores.map((store) => [
      storeKey(store),
      [
        preset(store, `${store.store.name}-global`, "*"),
        preset(store, `${store.store.name}-game`, "42"),
      ],
    ]),
  )
  let loading = false
  f.queryResult = (options) => ({
    data: { presets: catalogs.get(options.queryKey[1]) ?? [], errors: [] },
    isFetching: loading,
    isPending: false,
  })
  const previousStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (key) =>
      key.endsWith("default-removed") ? "true" : JSON.stringify(stores),
  }
  const render = () => f.render({ type: AppPresets, props: { appid: "42" } })
  const sections = (tree) => tree.filter((node) => node?.type === "section")
  try {
    const tree = render()
    assert.ok(tree.indexOf("Second") < tree.indexOf("First"))
    assert.deepEqual(
      sections(tree).map((section) => section.props["aria-label"]),
      ["Game presets", "Global presets", "Game presets", "Global presets"],
    )
    assert.deepEqual(
      sections(tree).map((section) =>
        f
          .render(section)
          .filter((node) => node?.type === "DialogButton")
          .map((node) => node.props["aria-label"]),
      ),
      [
        ["Use Second-game"],
        ["Use Second-global"],
        ["Use First-game"],
        ["Use First-global"],
      ],
    )
    assert.equal(tree.filter((node) => node?.type === "hr").length, 4)

    catalogs.set(storeKey(stores[0]), [])
    catalogs.set(storeKey(stores[1]), [preset(stores[1], "only-global", "*")])
    const globalOnly = render()
    assert.equal(globalOnly.includes("Second"), false)
    assert.deepEqual(
      sections(globalOnly).map((section) => section.props["aria-label"]),
      ["Global presets"],
    )

    loading = true
    assert.equal(
      sections(render()).length,
      1,
      "cached groups remain visible during refresh",
    )
  } finally {
    globalThis.localStorage = previousStorage
  }
})

test("the preset page rebinds shared global definitions to the current game and refreshes both scopes", async () => {
  const { AppPresets } = await import(
    await sourceModule("src/teams/app-presets/app-presets.tsx", boundaries)
  )
  const { parsePresetDefinition } = await import(
    await sourceModule("src/teams/app-presets/model.ts")
  )
  const store = {
    url: "https://fixture.test/store.json",
    store: {
      name: "Store",
      description: "",
      type: "github",
      github: { repository: "example/store", branch: "main" },
    },
  }
  const definition = parsePresetDefinition(
    {
      id: "universal",
      name: "Universal",
      author: "Example",
      description: "",
      launchOptions: [{ recipeId: "renderer", launchOptionId: "install" }],
    },
    "universal.json",
  )
  const f = harness({
    profiles: {},
    launchOptions: [],
    environmentVariableMerges: [],
  })
  const applied = [],
    refetched = [],
    globalKeys = new Set()
  f.actions = {
    settings: f.settings,
    loading: false,
    applyAppPreset: async (preset) => {
      applied.push(preset)
      return { selected: 0, skipped: [] }
    },
  }
  f.queryResult = (options) => {
    const scope = options.queryKey[2]
    if (options.queryKey[0] !== "app-presets")
      return { data: [], isFetching: false }
    if (scope === "*") globalKeys.add(JSON.stringify(options.queryKey))
    return {
      data: { presets: scope === "*" ? [definition] : [], errors: [] },
      isPending: false,
      isFetching: false,
      refetch: async () => {
        refetched.push(scope)
      },
    }
  }
  const previousStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (key) =>
      key.endsWith("default-removed") ? "true" : JSON.stringify([store]),
  }
  try {
    for (const appid of ["42", "43"]) {
      const tree = f.render({ type: AppPresets, props: { appid } })
      button(tree, "Universal").props.onClick()
      const modal = f.modals.at(-1)
      button(f.render(modal.element), "Apply preset anyway").props.onClick()
      await tick()
      assert.equal(applied.at(-1).appid, appid)
      assert.equal(applied.at(-1).sourceAppid, "*")
      assert.equal(modal.closed, true)
      if (appid === "43") button(tree, "Refresh presets").props.onClick()
    }
    assert.equal(globalKeys.size, 1)
    assert.notEqual(applied[0].key, applied[1].key)
    assert.deepEqual(refetched, ["43", "*"])
    assert.equal(definition.appid, undefined)
  } finally {
    globalThis.localStorage = previousStorage
  }
})

test("the real settings hook exposes awaited preset actions backed by the current query cache", async () => {
  const { usePresetSettings } = await import(
    await sourceModule("src/teams/app-presets/use-preset-settings.ts", {
      "../../components/plugin-provider": dataURL(
        `export const usePlugin=()=>({settings:globalThis.__presetUI.service,store:{toProfileKey:id=>"library:"+id},loading:false});`,
      ),
      "@tanstack/react-store": dataURL(
        `export const useStore=store=>store.state;`,
      ),
    })
  )
  const { parsePreset, prepareRecipeImport, isPresetSelected } = await import(
    await sourceModule("src/teams/app-presets/model.ts")
  )
  const f = harness({
    profiles: {},
    launchOptions: [],
    environmentVariableMerges: [],
  })
  f.service = createSettingsService({
    loadSettings: async () => structuredClone(f.settings),
    saveSettings: async (settings) => {
      f.writes.push(settings)
      f.settings = settings
    },
  })
  await f.service.load()
  let actions
  const element = {
    type: () => {
      actions = usePresetSettings()
      return null
    },
    props: {},
  }
  f.render(element)
  f.render(element)
  assert.equal(typeof actions.applyAppPreset, "function")
  const store = {
    url: "https://fixture.test/store.json",
    store: {
      name: "Store",
      description: "",
      type: "github",
      github: { repository: "example/store", branch: "main" },
    },
  }
  const prepared = prepareRecipeImport(
    {
      id: "renderer",
      name: "Renderer",
      launchOptions: [{ id: "install", on: "setup && %command%" }],
    },
    store,
  )
  const { launchOptionFactory } = await import("../src/core/shared.ts")
  await actions.savePresetRecipe(
    prepared.launchOptions.map(launchOptionFactory),
    [],
  )
  const preset = parsePreset(
    {
      id: "example",
      name: "Example",
      author: "Example",
      description: "",
      launchOptions: [{ recipeId: "renderer", launchOptionId: "install" }],
    },
    "example.json",
    store,
    "42",
  )
  await actions.applyAppPreset(preset)
  assert.equal(f.writes.length, 2)
  assert.equal(
    isPresetSelected(preset, f.settings, actions.toProfileKey(preset.appid)),
    true,
  )
  assert.equal(f.settings.profiles["42"], undefined)
  assert.deepEqual(f.settings.profiles["library:42"].state, { install: true })
  f.service.dispose()
})

test("the per-app launch options page wires Presets and the Advanced selection reset to its exact app", async () => {
  const stub = (names) =>
    dataURL(names.map((name) => `export const ${name}='${name}';`).join(""))
  const mocks = {
    ...boundaries,
    "@decky/api": dataURL(
      `export const fetchNoCors=()=>{throw new Error('Unexpected network')},FileSelectionType={},openFilePicker=()=>{},toaster={};`,
    ),
    "@decky/ui": dataURL(
      `export * from '${ui}'; export const NavEntryPositionPreferences={},Tabs='Tabs',TextField='TextField',ToggleField='ToggleField'; export const useParams=()=>({appid:'1903340'});export const findModule=()=>({TabCount:'count'});`,
    ),
    "../../../../components/plugin-provider": dataURL(
      `export const usePlugin=()=>globalThis.__presetUI.actions;export const useConfirmation=()=>{};`,
    ),
    "../../../../core/machines": import.meta
      .resolve("../src/core/machines/index.ts"),
    "../../components/launch-option-list": stub(["LaunchOptionList"]),
  }
  for (const [module, names] of Object.entries({
    "../../../../components/action-menu-button": ["ActionMenuButton"],
    "../../../../components/create-launch-option-form": [
      "CreateLaunchOptionForm",
    ],

    "../../../../components/launch-option-focus": ["LaunchOptionFocusList"],
    "../../../../components/update-launch-option-form": [
      "UpdateLaunchOptionForm",
    ],
    "../../../../components/update-launch-option-group-form": [
      "UpdateLaunchOptionGroupForm",
    ],
    "../../components/inactive-auto-manage-warning": [
      "InactiveAutoManageWarning",
    ],
    "../../components/add-launch-option-row": ["AddLaunchOptionRow"],
    "../../components/launch-options-backups-modal": [
      "LaunchOptionsBackupsModal",
    ],
    "../../components/modal-wrapper": ["ModalWrapper"],
  }))
    mocks[module] = stub(names)
  const { AppLaunchOptionsPage } = await import(
    await sourceModule(
      "src/teams/launch-options/views/[_appid]/index.tsx",
      mocks,
    )
  )
  const f = harness({
    profiles: {},
    launchOptions: [],
    environmentVariableMerges: [],
  })
  const { setup } = await import("./core-fixture.mjs")
  const ctx = setup({ after() {} })
  ctx.store.subscribeApp = () => () => {}
  ctx.store.toProfileKey = (id) => id
  ctx.platform.data.profiles = {
    1903340: { state: { x: true }, originalLaunchOptions: "--kept" },
  }
  await ctx.settings.load()
  f.actions = ctx
  globalThis.window = {
    setTimeout: (fn) => {
      queueMicrotask(fn)
      return 1
    },
    clearTimeout: () => {},
  }
  // Keep the keyed page mounted through the machine's async startup.
  const page = AppLaunchOptionsPage()
  f.render(page)
  await tick()
  const tree = f.render(page)
  const tabs = tree.find((node) => node?.type === "Tabs").props.tabs
  const presets = tabs.find((tab) => tab.title === "Presets")
  assert.ok(presets, "Presets is an actual app-page tab")
  assert.equal(presets.content.props.appid, "1903340")
  assert.equal(presets.content.type.name, "AppPresets")
  const advancedContent = tabs.find((tab) => tab.title === "Advanced").content
  const advanced = f.render(advancedContent)
  const reset = advanced.find(
    (node) =>
      node?.type === "ButtonItem" &&
      node.props.label === "Reset launch options selection",
  )
  assert.equal(
    advanced.find((node) => node?.type === "Focusable").props.children.at(-1),
    reset,
  )
  assert.equal(reset.props.children, "Reset")
  assert.equal(reset.props.layout, undefined)
  assert.equal(reset.props.disabled, false)
  reset.props.onClick()
  await tick()
  assert.deepEqual(ctx.platform.data.profiles["1903340"], {
    state: {},
    originalLaunchOptions: "--kept",
  })
  assert.equal(typeof presets.content.props.onReset, "function")
  f.unmount(page)
  ctx.settings.dispose()
})

test("the preset menu opens the store first and keeps selection reset available while presets load", async () => {
  const { AppPresets } = await import(
    await sourceModule("src/teams/app-presets/app-presets.tsx", boundaries)
  )
  const f = harness({
    profiles: {},
    launchOptions: [],
    environmentVariableMerges: [],
  })
  let resetAppid
  f.actions = {
    settings: f.settings,
    loading: false,
    resetAppLaunchOptionSelection: (appid) => {
      resetAppid = appid
    },
  }
  const previousStorage = globalThis.localStorage
  globalThis.localStorage = { getItem: () => null }
  f.queryResult = () => ({ isFetching: true, isPending: true })
  try {
    const tree = f.render({
      type: AppPresets,
      props: {
        appid: "42",
        onReset: () => f.actions.resetAppLaunchOptionSelection("42"),
      },
    })
    const refresh = tree.find(
      (node) => node?.props?.children === "Refresh presets",
    )
    assert.equal(refresh.props.disabled, true)
    const actions = tree.find(
      (node) => node?.props?.["aria-label"] === "Preset actions",
    )
    assert.equal(actions.props.disabled, false)
    actions.props.onClick({ currentTarget: {} })
    assert.equal(f.menus.length, 1)
    const menu = f.menus[0]
    const entries = f
      .render(menu.element)
      .filter((node) => node?.type === "MenuItem")
    assert.deepEqual(
      entries.map((node) => node.props.children),
      ["Open recipe store", "Reset launch options selection"],
    )
    entries[0].props.onSelected()
    assert.equal(menu.hidden, true)
    assert.deepEqual(f.navigations, ["/launch-options-store/stores"])
    actions.props.onClick({ currentTarget: {} })
    const resetMenu = f.menus[1]
    const reset = f
      .render(resetMenu.element)
      .find(
        (node) =>
          node?.type === "MenuItem" &&
          node.props.children === "Reset launch options selection",
      )
    reset.props.onSelected()
    assert.equal(resetMenu.hidden, true)
    assert.equal(resetAppid, "42")
  } finally {
    globalThis.localStorage = previousStorage
  }
})

test("missing options in an imported recipe offer reviewed re-import even when none of its preset references resolve", async () => {
  const { PresetDialog } = await import(
    await sourceModule("src/teams/app-presets/app-presets.tsx", boundaries)
  )
  const { parsePreset, prepareRecipeImport } = await import(
    await sourceModule("src/teams/app-presets/model.ts")
  )
  const { launchOptionFactory } = await import("../src/core/shared.ts")
  const store = {
    url: "https://fixture.test/store.json",
    store: {
      name: "Store",
      description: "",
      type: "github",
      github: { repository: "example/store", branch: "main" },
    },
  }
  const preset = parsePreset(
    {
      id: "test",
      name: "Test",
      author: "Example",
      description: "",
      launchOptions: [{ recipeId: "renderer", launchOptionId: "missing" }],
    },
    "test.json",
    store,
    "42",
  )
  const imported = prepareRecipeImport(
    {
      id: "renderer",
      name: "Renderer",
      launchOptions: [{ id: "unreferenced", on: "%command%" }],
    },
    store,
  )
  const f = harness({
    profiles: {},
    launchOptions: imported.launchOptions.map(launchOptionFactory),
    environmentVariableMerges: [],
  })
  f.actions = {
    settings: f.settings,
    loading: false,
    savePresetRecipe: async () => {},
    applyAppPreset: async () => {},
  }
  f.queryResult = () => ({
    data: [
      {
        id: "renderer",
        name: "Renderer",
        launchOptions: [{ id: "missing", on: "new %command%" }],
      },
    ],
    isFetching: false,
  })
  const tree = f.render({
    type: PresetDialog,
    props: { preset, signal: new AbortController().signal, onClose: () => {} },
  })
  assert.equal(button(tree, "Add Renderer recipe").props.disabled, false)
  assert.equal(
    tree.some((node) => node?.props?.role === "alert"),
    false,
  )
  const reader = tree.find((node) => node?.type === "ModalScrollContent")
  assert.equal(
    button(f.render(reader), "Add Renderer recipe"),
    undefined,
    "recipe buttons must not bubble gamepad direction events through the scroll reader",
  )
  let recipeFocus = 0
  button(tree, "Add Renderer recipe").props.ref.current = {
    focus: () => recipeFocus++,
  }
  reader.props.onFocusNext()
  assert.equal(recipeFocus, 1, "leaving the reader enters the recipe controls")
})

test("conflicting choices discovered in an unimported recipe cannot partially apply through the dialog", async () => {
  const { PresetDialog } = await import(
    await sourceModule("src/teams/app-presets/app-presets.tsx", boundaries)
  )
  const { parsePreset, prepareRecipeImport } = await import(
    await sourceModule("src/teams/app-presets/model.ts")
  )
  const { launchOptionFactory } = await import("../src/core/shared.ts")
  const store = {
    url: "https://fixture.test/store.json",
    store: {
      name: "Store",
      description: "",
      type: "github",
      github: { repository: "example/store", branch: "main" },
    },
  }
  const recipe = {
    id: "renderer",
    name: "Renderer",
    launchOptions: [
      { id: "low", valueId: "quality", valueName: "Low" },
      { id: "high", valueId: "quality", valueName: "High" },
    ],
  }
  const preset = parsePreset(
    {
      id: "test",
      name: "Test",
      author: "Example",
      description: "",
      launchOptions: recipe.launchOptions.map((option) => ({
        recipeId: "renderer",
        launchOptionId: option.id,
      })),
    },
    "test.json",
    store,
    "42",
  )
  const prepared = prepareRecipeImport(recipe, store)
  const f = harness({
    profiles: {},
    launchOptions: [launchOptionFactory(prepared.launchOptions[0])],
    environmentVariableMerges: [],
  })
  f.actions = {
    settings: f.settings,
    loading: false,
    ...presetActions(
      () => f.settings,
      async (settings) => {
        f.writes.push(settings)
      },
    ),
  }
  f.queryResult = () => ({ data: [recipe], isFetching: false })
  const tree = f.render({
    type: PresetDialog,
    props: { preset, signal: new AbortController().signal, onClose: () => {} },
  })
  const apply = button(tree, "Apply preset anyway")
  assert.equal(apply.props.disabled, true)
  const add = button(tree, "Add Renderer recipe")
  assert.equal(add.props.disabled, true)
  const alert = tree.find((node) => node?.props?.role === "alert")
  assert.match(alert?.props.children, /Conflicting preset choices for quality/)
  assert.match(
    alert.props.children,
    /before adding recipes or applying the preset/,
  )
  assert.equal(
    tree.some(
      (node) =>
        typeof node === "string" &&
        node.includes("Add their corresponding recipes"),
    ),
    false,
  )
  add.props.onClick()
  apply.props.onClick()
  await tick()
  assert.equal(f.writes.length, 0)
})

test("declining reviewed import applies only the explicitly confirmed subset and lists every skipped reference", async () => {
  const { PresetDialog } = await import(
    await sourceModule("src/teams/app-presets/app-presets.tsx", boundaries)
  )
  const { parsePreset, prepareRecipeImport, isPresetSelected } = await import(
    await sourceModule("src/teams/app-presets/model.ts")
  )
  const { launchOptionFactory } = await import("../src/core/shared.ts")
  const store = {
    url: "https://fixture.test/store.json",
    store: {
      name: "Store",
      description: "",
      type: "github",
      github: { repository: "example/store", branch: "main" },
    },
  }
  const recipe = {
    id: "renderer",
    name: "Renderer",
    launchOptions: [
      { id: "available", on: "available %command%" },
      { id: "missing", on: "missing %command%" },
    ],
  }
  const preset = parsePreset(
    {
      id: "test",
      name: "Test",
      author: "Example",
      description: "",
      launchOptions: [
        { recipeId: "renderer", launchOptionId: "available" },
        { recipeId: "renderer", launchOptionId: "missing" },
        { recipeId: "absent", launchOptionId: "unavailable" },
      ],
    },
    "test.json",
    store,
    "42",
  )
  const f = harness({
    profiles: {},
    launchOptions: [
      launchOptionFactory(prepareRecipeImport(recipe, store).launchOptions[0]),
    ],
    environmentVariableMerges: [],
  })
  f.actions = {
    get settings() {
      return f.settings
    },
    loading: false,
    ...presetActions(
      () => f.settings,
      async (settings) => {
        f.settings = settings
        f.writes.push(settings)
      },
    ),
  }
  f.queryResult = () => ({ data: [recipe], isFetching: false })
  const element = {
    type: PresetDialog,
    props: { preset, signal: new AbortController().signal, onClose: () => {} },
  }
  let tree = f.render(element)
  button(tree, "Add Renderer recipe").props.onClick()
  await tick()
  assert.equal(f.writes.length, 0)
  const importModal = f.modals[0]
  button(f.render(importModal.element), "Cancel").props.onClick()
  await tick()
  assert.equal(f.writes.length, 0)
  tree = f.render(element)
  button(tree, "Apply preset anyway").props.onClick()
  await tick()
  assert.equal(f.writes.length, 1)
  assert.equal(isPresetSelected(preset, f.settings), false)
  assert.equal(f.notifications.at(-1).title, "Applied Test preset")
  assert.equal(f.notifications.at(-1).body, "1 launch option applied")
  assert.equal(
    f.settings.profiles[42].state[f.settings.launchOptions[0].id],
    true,
  )
})

test("store sections require an available preset and preserve loading, empty and refresh states", async () => {
  const { AppPresets } = await import(
    await sourceModule("src/teams/app-presets/app-presets.tsx", boundaries)
  )
  const { parsePreset } = await import(
    await sourceModule("src/teams/app-presets/model.ts")
  )
  const stores = ["One", "Two"].map((name) => ({
    url: `https://${name}.test/store.json`,
    store: {
      name,
      description: "",
      type: "github",
      github: { repository: "example/store", branch: "main" },
    },
  }))
  const preset = parsePreset(
    {
      id: "test",
      name: "Test",
      author: "Example",
      description: "Description",
      launchOptions: [{ recipeId: "renderer", launchOptionId: "option" }],
    },
    "test.json",
    stores[0],
    "42",
  )
  const f = harness({
    profiles: {},
    launchOptions: [],
    environmentVariableMerges: [],
  })
  f.actions = { settings: f.settings, loading: false }
  globalThis.localStorage = {
    getItem: (key) =>
      key.endsWith("default-removed") ? "true" : JSON.stringify(stores),
  }
  const refetches = []
  const enabled = []
  f.queryResult = (options) => {
    enabled.push(options.enabled)
    return {
      data: options.queryKey[1].includes("One.test")
        ? { presets: [preset], errors: [] }
        : undefined,
      error: options.queryKey[1].includes("Two.test")
        ? new Error("Rate limit")
        : null,
      isFetching: false,
      isPending: false,
      refetch: async () => {
        refetches.push(options.queryKey[2])
      },
    }
  }
  const page = { type: AppPresets, props: { appid: "42" } }
  f.restoring = true
  const restoring = f.render(page)
  assert.equal(button(restoring, "Test"), undefined)
  assert.equal(button(restoring, "Refresh presets").props.disabled, true)
  assert.ok(
    enabled.every((value) => value === false),
    "network queries wait for persisted data",
  )
  f.restoring = false
  enabled.length = 0
  let tree = f.render(page)
  assert.ok(enabled.every((value) => value === true))
  assert.ok(button(tree, "Test"))
  assert.equal(tree.includes("Rate limit"), false)
  assert.deepEqual(
    tree
      .filter((node) => node?.type === "strong")
      .map((node) => node.props.children[0]),
    ["One"],
    "stores without presets have no heading, even when their request fails",
  )
  button(tree, "Refresh presets").props.onClick()
  assert.deepEqual(refetches, ["42", "*", "42", "*"])
  f.queryResult = () => ({
    error: new Error("No internet connection"),
    isFetching: false,
    isPending: false,
  })
  tree = f.render(page)
  assert.equal(
    tree.some((node) => node?.type === "strong"),
    false,
  )
  assert.equal(tree.includes("No internet connection"), false)
  assert.ok(tree.includes("No presets found for this app."))
  f.queryResult = () => ({
    data: { presets: [preset], errors: ["One invalid preset"] },
    isFetching: false,
    isPending: false,
  })
  tree = f.render(page)
  assert.ok(button(tree, "Test"))
  assert.ok(
    tree.includes("One invalid preset"),
    "visible stores show partial errors",
  )
  f.queryResult = () => ({
    data: { presets: [], errors: ["Invalid preset"] },
    isFetching: false,
    isPending: false,
  })
  tree = f.render(page)
  assert.equal(
    tree.some((node) => node?.type === "strong"),
    false,
  )
  assert.equal(tree.includes("Invalid preset"), false)
  assert.ok(tree.includes("No presets found for this app."))
  f.queryResult = () => ({ isPending: true, isFetching: true })
  tree = f.render(page)
  assert.ok(
    tree.some((node) => node?.props?.["aria-label"] === "Loading presets"),
  )
  f.queryResult = () => ({
    data: { presets: [preset], errors: ["Previous error"] },
    isPending: false,
    isFetching: true,
  })
  tree = f.render(page)
  assert.equal(
    tree.some((node) => node?.props?.["aria-label"] === "Loading presets"),
    false,
  )
  assert.ok(button(tree, "Test"), "cached presets stay usable while refreshing")
  assert.equal(button(tree, "Refresh presets").props.disabled, true)
  f.queryResult = () => ({
    data: { presets: [preset], errors: [] },
    error: new Error("No internet connection"),
    isPending: false,
    isFetching: false,
  })
  tree = f.render(page)
  assert.ok(button(tree, "Test"), "a failed refresh keeps the offline list")
  assert.equal(button(tree, "Refresh presets").props.disabled, false)
  f.queryResult = () => ({
    data: { presets: [], errors: [] },
    isPending: false,
    isFetching: false,
  })
  tree = f.render(page)
  assert.ok(tree.includes("No presets found for this app."))
})

test("recipe discovery allows partial application and app unmount blocks stale writes", async () => {
  const { AppPresets } = await import(
    await sourceModule("src/teams/app-presets/app-presets.tsx", boundaries)
  )
  const { parsePreset } = await import(
    await sourceModule("src/teams/app-presets/model.ts")
  )
  const store = {
    url: "https://fixture.test/store.json",
    store: {
      name: "Store",
      description: "",
      type: "github",
      github: { repository: "example/store", branch: "main" },
    },
  }
  const preset = parsePreset(
    {
      id: "test",
      name: "Test",
      author: "Example",
      description: "",
      launchOptions: [{ recipeId: "renderer", launchOptionId: "option" }],
    },
    "test.json",
    store,
    "42",
  )
  const f = harness({
    profiles: {},
    launchOptions: [],
    environmentVariableMerges: [],
  })
  let writes = 0
  f.actions = {
    settings: f.settings,
    loading: false,
    applyAppPreset: async () => {
      writes++
      return { selected: 0, skipped: preset.launchOptions }
    },
  }
  globalThis.localStorage = {
    getItem: (key) =>
      key.endsWith("default-removed") ? "true" : JSON.stringify([store]),
  }
  f.queryResult = (options) =>
    options.queryKey[0] === "app-presets"
      ? { data: { presets: [preset], errors: [] }, isFetching: false }
      : { data: [], isFetching: true }
  const page = { type: AppPresets, props: { appid: "42" } }
  button(f.render(page), "Test").props.onClick()
  const modal = f.modals[0]
  let tree = f.render(modal.element)
  assert.equal(button(tree, "Apply preset anyway").props.disabled, false)
  button(tree, "Apply preset anyway").props.onClick()
  await tick()
  assert.equal(
    writes,
    1,
    "recipe discovery must not block applying imported options",
  )
  assert.equal(modal.closed, true)
  f.queryResult = () => ({ data: [], isFetching: false })
  tree = f.render(modal.element)
  f.unmount(page)
  assert.equal(modal.closed, true)
  button(tree, "Apply preset anyway").props.onClick()
  await tick()
  assert.equal(writes, 1, "leaving the app cancels its old dialog")
})

test("preset recipe review reflects preserved globals rather than importing a recipe's global defaults", async () => {
  const { PresetDialog } = await import(
    await sourceModule("src/teams/app-presets/app-presets.tsx", boundaries)
  )
  const { parsePreset } = await import(
    await sourceModule("src/teams/app-presets/model.ts")
  )
  const store = {
    url: "https://fixture.test/store.json",
    store: {
      name: "Store",
      description: "",
      type: "github",
      github: { repository: "example/store", branch: "main" },
    },
  }
  const preset = parsePreset(
    {
      id: "test",
      name: "Test",
      author: "Example",
      description: "",
      launchOptions: [{ recipeId: "renderer", launchOptionId: "option" }],
    },
    "test.json",
    store,
    "42",
  )
  const f = harness({
    profiles: {},
    launchOptions: [],
    environmentVariableMerges: [],
  })
  f.actions = {
    settings: f.settings,
    loading: false,
    savePresetRecipe: async () => {},
  }
  f.queryResult = () => ({
    data: [
      {
        id: "renderer",
        name: "Renderer",
        launchOptions: [
          {
            id: "option",
            enableGlobally: true,
            on: "global-default %command%",
          },
        ],
      },
    ],
    isFetching: false,
  })
  const tree = f.render({
    type: PresetDialog,
    props: { preset, signal: new AbortController().signal, onClose: () => {} },
  })
  button(tree, "Add Renderer recipe").props.onClick()
  await tick()
  const review = f.render(f.modals[0].element)
  assert.ok(review.includes("global-default %command%"))
  assert.equal(
    review.some((node) => node?.props?.["aria-label"] === "Enable globally"),
    false,
  )
  button(review, "Cancel").props.onClick()
  await tick()
})

test("a reviewed re-import that still lacks a reference reports it as skipped, never complete", async () => {
  const { PresetDialog } = await import(
    await sourceModule("src/teams/app-presets/app-presets.tsx", boundaries)
  )
  const { parsePreset, prepareRecipeImport, isPresetSelected } = await import(
    await sourceModule("src/teams/app-presets/model.ts")
  )
  const { launchOptionFactory } = await import("../src/core/shared.ts")
  const store = {
    url: "https://fixture.test/store.json",
    store: {
      name: "Store",
      description: "",
      type: "github",
      github: { repository: "example/store", branch: "main" },
    },
  }
  const recipe = {
    id: "renderer",
    name: "Renderer",
    launchOptions: [{ id: "old", on: "old %command%" }],
  }
  const preset = parsePreset(
    {
      id: "test",
      name: "Test",
      author: "Example",
      description: "",
      launchOptions: [{ recipeId: "renderer", launchOptionId: "missing" }],
    },
    "test.json",
    store,
    "42",
  )
  const f = harness({
    profiles: {},
    launchOptions: prepareRecipeImport(recipe, store).launchOptions.map(
      launchOptionFactory,
    ),
    environmentVariableMerges: [],
  })
  f.actions = {
    get settings() {
      return f.settings
    },
    loading: false,
    ...presetActions(
      () => f.settings,
      async (settings) => {
        f.settings = settings
        f.writes.push(settings)
      },
    ),
  }
  f.queryResult = () => ({ data: [recipe], isFetching: false })
  const element = {
    type: PresetDialog,
    props: { preset, signal: new AbortController().signal, onClose: () => {} },
  }
  button(f.render(element), "Add Renderer recipe").props.onClick()
  await tick()
  button(
    f.render(f.modals[0].element),
    "Add to Decky Launch Options",
  ).props.onClick()
  await tick()
  assert.equal(f.writes.length, 1)
  const tree = f.render(element)
  assert.ok(button(tree, "Apply preset anyway"))
  button(tree, "Apply preset anyway").props.onClick()
  await tick()
  assert.equal(isPresetSelected(preset, f.settings), false)
  assert.equal(f.settings.profiles[42], undefined)
  assert.equal(f.notifications.at(-1).title, "Applied Test preset")
  assert.equal(f.notifications.at(-1).body, "0 launch options applied")
})

const button = (tree, label) =>
  tree.find(
    (node) =>
      ["ButtonItem", "DialogButton", "DialogButtonPrimary"].includes(
        node?.type,
      ) &&
      (node.props.children === label ||
        node.props["aria-label"] === `Use ${label}`),
  )
const tick = () => new Promise((resolve) => setImmediate(resolve))

test("published app fixture flows through the preset dialog, existing recipe review, and real selection persistence", async () => {
  const { AppPresets } = await import(
    await sourceModule("src/teams/app-presets/app-presets.tsx", boundaries)
  )
  const { parsePreset, isPresetSelected } = await import(
    await sourceModule("src/teams/app-presets/model.ts")
  )
  const { presetQueryOptions } = await import(
    await sourceModule("src/teams/app-presets/discovery.ts")
  )
  const fixtureRoot = new URL("./fixtures/app-presets/", import.meta.url)
  const presetData = JSON.parse(
    await readFile(new URL("steam-deck.json", fixtureRoot), "utf8"),
  )
  const recipe = JSON.parse(
    await readFile(new URL("renderer.json", fixtureRoot), "utf8"),
  )
  const store = {
    url: "https://example.test/store.json",
    store: {
      name: "Fixture Store",
      description: "",
      type: "github",
      github: { repository: "example/recipes", branch: "fixture" },
    },
  }
  const preset = parsePreset(presetData, "steam-deck.json", store, "1903340")
  const catalogs = new Map([
    [
      JSON.stringify(presetQueryOptions(store, "1903340", () => {}).queryKey),
      { presets: [preset], errors: [] },
    ],
    [
      JSON.stringify([
        "store-recipes",
        "https://raw.githubusercontent.com/example/recipes/refs/heads/fixture/recipes.json",
      ]),
      [recipe],
    ],
  ])
  const f = harness(
    {
      profiles: {
        77: { state: { unrelated: true }, originalLaunchOptions: "--original" },
      },
      launchOptions: [],
      environmentVariableMerges: [],
    },
    catalogs,
  )
  f.actions = {
    get settings() {
      return f.settings
    },
    loading: false,
    ...presetActions(
      () => f.settings,
      async (settings) => {
        f.settings = settings
        f.writes.push(structuredClone(settings))
      },
    ),
  }
  globalThis.localStorage = {
    getItem: (key) =>
      key.endsWith("default-removed") ? "true" : JSON.stringify([store]),
  }
  const page = { type: AppPresets, props: { appid: "1903340" } }
  const list = f.render(page)
  assert.ok(list.includes(preset.description))
  button(list, preset.name).props.onClick()
  const modal = f.modals[0]
  assert.equal(
    modal.element.type,
    "PluginProvider",
    "Decky modal roots need the shared plugin services",
  )
  let review = f.render(modal.element)
  assert.ok(
    review.some((node) => node?.type === "ModalScrollContent"),
    "preset values are readable with controller scrolling",
  )
  assert.equal(f.writes.length, 0)
  assert.ok(
    review.includes(
      recipe.launchOptions.find(
        (option) => option.id === "dlor-optiscaler-install",
      ).name,
    ),
  )
  assert.equal(review.includes("On command"), false)
  const importButton = review.find(
    (node) =>
      typeof node?.props?.children === "string" &&
      /^Add /.test(node.props.children),
  )
  assert.ok(importButton, "missing recipes offer an explicit reviewed import")
  importButton.props.onClick()
  await tick()
  const importModal = f.modals[1]
  const importReview = f.render(importModal.element)
  assert.ok(
    importReview.includes(
      recipe.launchOptions.find(
        (option) => option.id === preset.launchOptions[0].launchOptionId,
      ).on,
    ),
  )
  assert.equal(f.writes.length, 0)
  button(importReview, "Add to Decky Launch Options").props.onClick()
  await tick()
  assert.equal(f.writes.length, 1)
  assert.equal(importModal.closed, true)
  review = f.render(modal.element)
  const optionList = review.find(
    (node) => node?.props?.["aria-label"] === "Preset launch options",
  )
  assert.equal(
    f.render(optionList).filter((node) => node?.type === "li").length,
    10,
  )
  assert.equal(review.includes("On command"), false)
  const applyPreset = f.actions.applyAppPreset
  f.actions.applyAppPreset = async () => {
    throw new Error("Could not save preset")
  }
  review = f.render(modal.element)
  button(review, "Apply preset").props.onClick()
  await tick()
  assert.equal(modal.closed, false)
  assert.equal(f.notifications.length, 0)
  review = f.render(modal.element)
  assert.ok(review.includes("Could not save preset"))
  let finishSave
  f.actions.applyAppPreset = async (...args) => {
    await new Promise((resolve) => {
      finishSave = resolve
    })
    return applyPreset(...args)
  }
  review = f.render(modal.element)
  button(review, "Apply preset").props.onClick()
  await tick()
  assert.equal(
    modal.closed,
    false,
    "keep the dialog open until saving succeeds",
  )
  assert.equal(f.notifications.length, 0)
  finishSave()
  await tick()
  assert.equal(modal.closed, true)
  assert.equal(f.notifications.at(-1).title, `Applied ${preset.name} preset`)
  assert.equal(f.notifications.at(-1).body, "10 launch options applied")
  assert.equal(f.writes.length, 2)
  assert.equal(isPresetSelected(preset, f.settings), true)
  assert.equal(preset.launchOptions.length, 10)
  assert.equal(
    Object.values(f.settings.profiles[1903340].state).filter(Boolean).length,
    10,
  )
  assert.deepEqual(f.settings.profiles[77], {
    state: { unrelated: true },
    originalLaunchOptions: "--original",
  })
  assert.ok(f.settings.launchOptions.every((option) => !option.enableGlobally))
  assert.ok(
    f
      .render(page)
      .some((node) => node?.props?.["aria-label"] === "Preset selected"),
  )
})

test("global-protected preset choices explain skips without reimport and only effective inherited matches show green", async () => {
  const { AppPresets } = await import(
    await sourceModule("src/teams/app-presets/app-presets.tsx", boundaries)
  )
  const { parsePreset, prepareRecipeImport } = await import(
    await sourceModule("src/teams/app-presets/model.ts")
  )
  const { launchOptionFactory } = await import("../src/core/shared.ts")
  const store = {
    url: "https://global.test/store.json",
    store: {
      name: "Store",
      description: "",
      type: "github",
      github: { repository: "global/recipes", branch: "main" },
    },
  }
  const recipe = {
    id: "renderer",
    name: "Renderer",
    launchOptions: [
      {
        id: "low",
        name: "Quality",
        valueId: "quality",
        valueName: "Low",
        enableGlobally: true,
        on: "QUALITY=low",
      },
      {
        id: "high",
        name: "Quality",
        valueId: "quality",
        valueName: "High",
        on: "QUALITY=high",
      },
    ],
  }
  const preset = parsePreset(
    {
      id: "global-test",
      name: "Global test",
      author: "Example",
      description: "",
      launchOptions: [{ recipeId: "renderer", launchOptionId: "high" }],
    },
    "global-test.json",
    store,
    "42",
  )
  globalThis.localStorage = {
    getItem: (key) =>
      key.endsWith("default-removed") ? "true" : JSON.stringify([store]),
  }
  for (const highImported of [true, false]) {
    const options = prepareRecipeImport(recipe, store).launchOptions.map(
      launchOptionFactory,
    )
    const f = harness({
      profiles: {},
      launchOptions: highImported ? options : options.slice(0, 1),
      environmentVariableMerges: [],
    })
    const before = structuredClone(f.settings)
    f.actions = {
      get settings() {
        return f.settings
      },
      loading: false,
      ...presetActions(
        () => f.settings,
        async (next) => {
          f.settings = next
          f.writes.push(next)
        },
      ),
    }
    f.queryResult = (options) => ({
      data:
        options.queryKey[0] === "app-presets"
          ? { presets: [preset], errors: [] }
          : [recipe],
      isFetching: false,
      isPending: false,
    })
    const page = { type: AppPresets, props: { appid: "42" } }
    assert.equal(
      f
        .render(page)
        .some((node) => node?.props?.["aria-label"] === "Preset selected"),
      false,
    )
    button(f.render(page), preset.name).props.onClick()
    const modal = f.modals[0]
    let tree = f.render(modal.element)
    assert.ok(
      tree.some((node) => typeof node === "string" && / — Skipped/.test(node)),
      "mark globally protected options as skipped before application",
    )
    assert.equal(
      tree.some(
        (node) =>
          typeof node?.props?.children === "string" &&
          /^Add /.test(node.props.children),
      ),
      false,
    )
    assert.equal(
      tree.some(
        (node) => typeof node === "string" && /Not imported/.test(node),
      ),
      false,
    )
    // A rollback can lift protection before the rendered button is replaced.
    f.settings = structuredClone(before)
    f.settings.launchOptions[0].enableGlobally = false
    button(tree, "Apply preset").props.onClick()
    await tick()
    assert.equal(modal.closed, false)
    assert.equal(f.writes.length, 0)
    assert.equal(f.notifications.length, 0)
    assert.ok(
      f
        .render(modal.element)
        .includes("Launch options changed. Review the preset again."),
    )
    f.settings = before
    tree = f.render(modal.element)
    button(tree, "Apply preset").props.onClick()
    await tick()
    assert.equal(modal.closed, true)
    assert.ok(
      f.notifications.at(-1).body.includes("0 launch options applied"),
      "selected count must not include a protected inactive choice",
    )
    assert.deepEqual(f.settings, before)
    assert.equal(f.writes.length, 0)
    assert.equal(
      f
        .render(page)
        .some((node) => node?.props?.["aria-label"] === "Preset selected"),
      false,
    )
    const matching = {
      ...preset,
      launchOptions: [{ recipeId: "renderer", launchOptionId: "low" }],
    }
    f.queryResult = (options) => ({
      data:
        options.queryKey[0] === "app-presets"
          ? { presets: [matching], errors: [] }
          : [recipe],
      isFetching: false,
    })
    assert.equal(
      f
        .render(page)
        .some((node) => node?.props?.["aria-label"] === "Preset selected"),
      true,
    )
    button(f.render(page), matching.name).props.onClick()
    const matchingTree = f.render(f.modals.at(-1).element)
    assert.ok(
      matchingTree.includes(" — Skipped"),
      "globally enabled options are marked skipped even when they already match",
    )
  }
})

test("preset recovery cannot save a stale protected preview, even on retry", async () => {
  const { PresetDialog } = await import(
    await sourceModule("src/teams/app-presets/app-presets.tsx", boundaries)
  )
  const { launchOptionFactory } = await import("../src/core/shared.ts")
  const store = {
    url: "https://fixture.test/store.json",
    store: { github: { repository: "example/store", branch: "main" } },
  }
  const recipe = {
    id: "renderer",
    name: "Renderer",
    launchOptions: [
      { id: "a", on: "--catalog" },
      { id: "b", on: "--missing" },
    ],
  }
  const original = {
    profiles: {},
    launchOptions: [
      launchOptionFactory({ id: "a", enableGlobally: true, on: "--original" }),
    ],
    environmentVariableMerges: [],
  }
  const f = harness(original)
  f.actions = {
    get settings() {
      return f.settings
    },
    loading: false,
    ...presetActions(
      () => f.settings,
      async (next) => {
        f.settings = next
        f.writes.push(next)
      },
    ),
  }
  f.queryResult = () => ({ data: [recipe], isFetching: false })
  const element = {
    type: PresetDialog,
    props: {
      preset: {
        id: "test",
        name: "Test",
        author: "Example",
        description: "",
        notes: [],
        store,
        appid: "42",
        launchOptions: [{ recipeId: "renderer", launchOptionId: "b" }],
      },
      signal: new AbortController().signal,
      onClose() {},
    },
  }
  const open = async () => {
    button(f.render(element), "Add Renderer recipe").props.onClick()
    await tick()
    return f.modals.at(-1)
  }
  const submit = async (modal) => {
    button(
      f.render(modal.element),
      "Add to Decky Launch Options",
    ).props.onClick()
    await tick()
  }

  const stale = await open()
  assert.ok(f.render(stale.element).includes("--original"))
  const replacement = {
    ...original,
    launchOptions: [launchOptionFactory({ id: "a", on: "--replacement" })],
  }
  f.settings = replacement
  await submit(stale)
  assert.equal(f.settings, replacement)
  assert.equal(stale.closed, false)
  assert.ok(
    f
      .render(stale.element)
      .some(
        (text) => typeof text === "string" && /reopen the recipe/.test(text),
      ),
  )
  f.settings = original
  await submit(stale)
  assert.equal(f.writes.length, 0)
  button(f.render(stale.element), "Cancel").props.onClick()
  await tick()

  f.settings = replacement
  const fresh = await open()
  assert.ok(f.render(fresh.element).includes("--catalog"))
  await submit(fresh)
  assert.equal(fresh.closed, true)
  assert.equal(f.writes.length, 1)
  assert.equal(
    f.settings.launchOptions.find((item) => item.id === "a").on,
    "--catalog",
  )
})

test("reviewed recovery imports available options while preserving globally protected definitions and manual overrides", async () => {
  const { PresetDialog } = await import(
    await sourceModule("src/teams/app-presets/app-presets.tsx", boundaries)
  )
  const { parsePreset, prepareRecipeImport, isPresetSelected } = await import(
    await sourceModule("src/teams/app-presets/model.ts")
  )
  const { launchOptionFactory } = await import("../src/core/shared.ts")
  const store = {
    url: "https://global.test/store.json",
    store: {
      name: "Store",
      description: "",
      type: "github",
      github: { repository: "global/recipes", branch: "main" },
    },
  }
  const recipe = {
    id: "renderer",
    name: "Renderer",
    launchOptions: [
      {
        id: "low",
        name: "Quality",
        valueId: "quality",
        valueName: "Low",
        enableGlobally: true,
        on: "QUALITY=low",
      },
      {
        id: "high",
        name: "Quality",
        valueId: "quality",
        valueName: "High",
        on: "QUALITY=high",
      },
      { id: "available", name: "Available", on: "AVAILABLE=1" },
    ],
  }
  const options = prepareRecipeImport(recipe, store).launchOptions.map(
    launchOptionFactory,
  )
  const f = harness({
    profiles: {
      42: {
        state: { [options[0].id]: false, unrelated: true },
        originalLaunchOptions: "kept",
      },
      77: { state: { other: true }, originalLaunchOptions: "other" },
    },
    launchOptions: options.slice(0, 2),
    environmentVariableMerges: [],
  })
  const before = structuredClone(f.settings)
  const preset = parsePreset(
    {
      id: "global-test",
      name: "Global test",
      author: "Example",
      description: "",
      launchOptions: [
        { recipeId: "renderer", launchOptionId: "high" },
        { recipeId: "renderer", launchOptionId: "available" },
      ],
    },
    "global-test.json",
    store,
    "42",
  )
  f.actions = {
    get settings() {
      return f.settings
    },
    loading: false,
    ...presetActions(
      () => f.settings,
      async (next) => {
        f.settings = next
        f.writes.push(next)
      },
    ),
  }
  f.queryResult = () => ({
    data: [
      {
        ...recipe,
        launchOptions: recipe.launchOptions.map((option) =>
          option.id === "low" ? { ...option, on: "QUALITY=changed" } : option,
        ),
      },
    ],
    isFetching: false,
  })
  const element = {
    type: PresetDialog,
    props: { preset, signal: new AbortController().signal, onClose: () => {} },
  }
  button(f.render(element), "Add Renderer recipe").props.onClick()
  await tick()
  assert.equal(f.writes.length, 0)
  button(
    f.render(f.modals[0].element),
    "Add to Decky Launch Options",
  ).props.onClick()
  await tick()
  assert.equal(f.writes.length, 1)
  for (const option of before.launchOptions)
    assert.deepEqual(
      f.settings.launchOptions.find((item) => item.id === option.id),
      option,
    )
  assert.deepEqual(f.settings.profiles, before.profiles)
  const applyAvailable = button(f.render(element), "Apply preset")
  assert.ok(
    applyAvailable,
    "global conflicts require explicit available-subset application",
  )
  applyAvailable.props.onClick()
  await tick()
  assert.deepEqual(f.settings.profiles[42].state, {
    ...before.profiles[42].state,
    [options[2].id]: true,
  })
  assert.deepEqual(f.settings.profiles[77], before.profiles[77])
  assert.equal(isPresetSelected(preset, f.settings), false)
  assert.equal(f.notifications.at(-1).body, "1 launch option applied")
})
