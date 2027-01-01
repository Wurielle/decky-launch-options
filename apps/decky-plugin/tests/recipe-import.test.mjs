import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import { readFile } from "node:fs/promises"
import ts from "typescript"
import { produce } from "immer"
import {
  defaultEnvironmentVariableMerges,
  launchOptionFactory,
} from "launch-options-core/shared"

import { normalizeSettings } from "launch-options-core/utils/settings"
import { createEnvironmentVariableMergeActions } from "launch-options-core/settings/environment-variable-merge-actions"
import { VanillaMachine } from "@zag-js/vanilla"
import { settle } from "launch-options-core/testing/machine"

const fileURL = (name) => new URL(`../${name}`, import.meta.url)
const dataURL = (source) =>
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
async function sourceModule(name, imports) {
  let source = ts.transpileModule(await readFile(fileURL(name), "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText
  for (const [from, to] of Object.entries(imports))
    source = source.replaceAll(`"${from}"`, JSON.stringify(to))
  return dataURL(source)
}

// Render the dialog and shared confirmation hook against a vanilla Zag actor.
// Stub React, Decky's modal host and the settings persistence boundary.
const jsx = dataURL(
  `export const Fragment = 'Fragment'; export const jsx = (type,props,key) => ({type,props,key}); export const jsxs = jsx;`,
)
const react = dataURL(`
  export const useRef = () => ({current:null});
  export const useState = initial => [initial, () => {}];
  export const createContext = () => ({
    Provider: ({value, children}) => {
      globalThis.__dloRecipeFixture.plugin = value;
      return children;
    },
  });
  export const useContext = () => globalThis.__dloRecipeFixture.plugin;
  export const useMemo = fn => fn();
  export const useEffect = fn => fn();
`)
const ui = dataURL(`
  export const ConfirmModal='ConfirmModal', DialogBody='DialogBody', DialogButton='DialogButton', DialogButtonPrimary='DialogButtonPrimary', DialogFooter='DialogFooter', DialogHeader='DialogHeader', Focusable='Focusable', ModalRoot='ModalRoot';
  export function showModal(element) { const modal={element,closed:false,Close(){this.closed=true}}; globalThis.__dloRecipeFixture.modals.push(modal); return modal; }
`)
const provider = await sourceModule("src/components/plugin-provider.tsx", {
  react,
  "react/jsx-runtime": jsx,
  "@decky/ui": ui,
  "@decky/api": dataURL(
    `export const toaster = {toast: notice => globalThis.__dloRecipeFixture.notifications.push(notice)};`,
  ),
  "@tanstack/react-store": dataURL(
    `export const useStore = (store, select = state => state) => select(store.state);`,
  ),
  "../adapters/decky": dataURL(
    `export const platformAdapter = {}, storeAdapter = {};`,
  ),
  "../stores": dataURL(`
    export const launchOptionsSyncService = {}, preferencesStore = {};
    export const settingsService = {
      load: async () => globalThis.__dloRecipeFixture.settings,
      readOnly: {get state(){return globalThis.__dloRecipeFixture.readOnly}},
      store: {get state(){return globalThis.__dloRecipeFixture.settings}, subscribe: () => () => {}},
      persisted: () => globalThis.__dloRecipeFixture.settings,
      committedSettings: () => undefined,
      lateCommit: () => undefined,
      update: mutate => globalThis.__dloRecipeFixture.update(mutate),
    };
  `),
})
async function loadDialog(platform) {
  const module = await sourceModule(
    "src/components/batch-add-launch-options.tsx",
    {
      "../utils/recipe-environment": dataURL(
        `export const deckyRecipePlatform = ${JSON.stringify(platform)};`,
      ),
      "launch-options-core/shared": import.meta
        .resolve("launch-options-core/shared"),
      "launch-options-core/machines": import.meta
        .resolve("launch-options-core/machines"),
      "@zag-js/react": dataURL(
        `export const useMachine = (machine, props) => globalThis.__dloRecipeFixture.useMachine(machine, props);`,
      ),
      "./plugin-provider": provider,
      react,
      "react/jsx-runtime": jsx,
      "@decky/ui": ui,
      "react-icons/fa": dataURL(`export const FaGlobe='FaGlobe';`),
      "./modal-scroll-content": dataURL(
        `export const ModalScrollContent='ModalScrollContent';`,
      ),
    },
  )
  return import(module)
}
const dialog = await loadDialog()

let fixture
beforeEach((t) => {
  fixture = {
    readOnly: false,
    settings: {
      profiles: {},
      launchOptions: [],
      environmentVariableMerges: structuredClone(
        defaultEnvironmentVariableMerges,
      ),
    },
    writes: [],
    modals: [],
    notifications: [],
    useMachine(machine, props) {
      const review = fixture.modals[0]
      if (!review.actor) {
        review.actor = new VanillaMachine(machine, props)
        review.actor.start()
        t.after(() => review.actor.stop())
      }
      return review.actor.service
    },
    async update(mutate) {
      fixture.settings = produce(fixture.settings, mutate)
      fixture.writes.push(structuredClone(fixture.settings))
    },
  }
  globalThis.__dloRecipeFixture = fixture
})

function nodes(element) {
  if (Array.isArray(element)) return element.flatMap(nodes)
  if (!element || typeof element !== "object") return [element]
  if (typeof element.type === "function")
    return nodes(element.type(element.props))
  return [element, ...nodes(element.props.children)]
}
function openRecipe(recipe) {
  dialog.importRecipe(recipe)
  return nodes(fixture.modals[0].element)
}
function expectToast(title, body) {
  assert.deepEqual(fixture.notifications, [
    { title, body, duration: 5000, critical: false },
  ])
}
const button = (tree, label) =>
  tree.find((node) => node?.props?.children === label)
async function click(tree, label) {
  const { props } = button(tree, label)
  assert.ok(!props.disabled)
  props.onClick()
  await settle()
  if (!fixture.modals[0].closed) return nodes(fixture.modals[0].element)
}
const recipe = {
  name: "Overlay pack",
  launchOptions: [
    { id: "overlay", name: "Overlay", on: 'MANGOHUD_CONFIG="cpu_temp"' },
  ],
  environmentVariableMerges: [
    { id: "mangohud-config", name: "MANGOHUD_CONFIG", delimiter: "," },
  ],
}

for (const os of ["windows", "linux"]) {
  test(`Decky on ${os} only offers compatible recipe events`, async () => {
    const host = await loadDialog(os)
    for (const environments of [
      ["linux", "windows"],
      [os],
      ["decky"],
      ["decky", os === "windows" ? "linux" : "windows"],
      ["future"],
      [],
      "decky",
      ["decky", os, null],
    ]) {
      host.importRecipe({ ...recipe, environments })
    }
    assert.deepEqual(fixture.modals, [])
    assert.deepEqual(fixture.writes, [])
    assert.deepEqual(fixture.notifications, [])

    host.importRecipe({ ...recipe, environments: [os, "decky"] })
    await click(nodes(fixture.modals[0].element), "Add all without review")
    fixture.modals[1].element.props.onOK()
    await settle()
    assert.equal(fixture.writes.length, 1)
    expectToast("Recipe imported", "Overlay pack recipe has been imported.")
  })
}

test("unknown OS only permits legacy recipe events", () => {
  dialog.importRecipe({
    ...recipe,
    environments: ["decky", "linux", "windows"],
  })
  assert.deepEqual(fixture.modals, [])
  openRecipe(recipe)
  assert.equal(fixture.modals.length, 1)
})

test("the provider shows provisional settings without hiding the review", async () => {
  fixture.readOnly = true
  const tree = openRecipe(recipe)
  assert.ok(
    tree.some((node) => typeof node === "string" && node.includes("read-only")),
  )
  assert.ok(tree.includes("MANGOHUD_CONFIG"))
  fixture.readOnly = false
  const refreshed = await click(tree, "Refresh settings")
  assert.ok(!button(refreshed, "Refresh settings"))
  assert.ok(refreshed.includes("MANGOHUD_CONFIG"))
  assert.equal(fixture.writes.length, 0)
})

test("recipe review shows commands and merge delimiters, then saves both in one write", async () => {
  const tree = openRecipe(recipe)
  assert.ok(tree.some((node) => node === 'MANGOHUD_CONFIG="cpu_temp"'))
  assert.ok(
    tree.some(
      (node) =>
        node?.props?.["aria-label"] === "Environment variable merges to add",
    ),
  )
  assert.ok(tree.includes("MANGOHUD_CONFIG"))
  assert.ok(tree.includes('\",\"'))
  assert.ok(tree.includes("Launch Options"))
  assert.equal(fixture.writes.length, 0)
  assert.deepEqual(fixture.notifications, [])
  await click(tree, "Add to Launch Options")
  expectToast("Recipe imported", "Overlay pack recipe has been imported.")
  assert.equal(fixture.writes.length, 1)
  assert.equal(fixture.settings.launchOptions[0].on, recipe.launchOptions[0].on)
  assert.deepEqual(
    fixture.settings.environmentVariableMerges,
    defaultEnvironmentVariableMerges,
  )
  assert.equal(fixture.modals[0].closed, true)
})

test("cancel and declining the shortcut confirmation import nothing", async () => {
  const tree = openRecipe(recipe)
  await click(tree, "Add all without review")
  const confirmation = fixture.modals[1]
  assert.match(
    confirmation.element.props.strDescription,
    /Environment variable merges affect how environment variables combine across active launch options/,
  )
  confirmation.element.props.onCancel()
  await settle()
  assert.equal(confirmation.closed, true)
  assert.equal(fixture.modals[0].closed, false)
  await click(nodes(fixture.modals[0].element), "Cancel")
  assert.equal(fixture.modals[0].closed, true)
  assert.equal(fixture.writes.length, 0)
  assert.deepEqual(fixture.notifications, [])
})

test("Add all without review imports the rules along with the launch options", async () => {
  const tree = openRecipe({
    ...recipe,
    environmentVariableMerges: [
      { id: "custom", name: "EXAMPLE_CONFIG", delimiter: "::" },
    ],
  })
  await click(tree, "Add all without review")
  assert.equal(fixture.writes.length, 0)
  assert.deepEqual(fixture.notifications, [])
  fixture.modals[1].element.props.onOK()
  await settle()
  expectToast("Recipe imported", "Overlay pack recipe has been imported.")
  assert.equal(fixture.writes.length, 1)
  assert.ok(
    fixture.settings.launchOptions.some((option) => option.id === "overlay"),
  )
  assert.deepEqual(fixture.settings.environmentVariableMerges[0], {
    id: "custom",
    name: "EXAMPLE_CONFIG",
    delimiter: "::",
  })
})

test("reimport updates shared rules by ID without resetting app/global choices or unrelated rules", async () => {
  fixture.settings.profiles["42"] = {
    state: { overlay: false },
    originalLaunchOptions: "original",
  }
  fixture.settings.launchOptions = [
    launchOptionFactory({ ...recipe.launchOptions[0], enableGlobally: true }),
  ]
  const initialProfiles = structuredClone(fixture.settings.profiles)
  for (let i = 0; i < 2; i++) {
    fixture.modals = []
    const tree = openRecipe({
      ...recipe,
      environmentVariableMerges: [
        { ...recipe.environmentVariableMerges[0], delimiter: ";" },
      ],
    })
    await click(tree, "Add to Launch Options")
  }
  assert.equal(fixture.settings.launchOptions.length, 1)
  assert.equal(fixture.settings.launchOptions[0].enableGlobally, true)
  assert.deepEqual(fixture.settings.profiles, initialProfiles)
  assert.equal(
    fixture.settings.environmentVariableMerges.length,
    defaultEnvironmentVariableMerges.length,
  )
  assert.equal(
    fixture.settings.environmentVariableMerges.find(
      (merge) => merge.id === "mangohud-config",
    ).delimiter,
    ";",
  )
  assert.deepEqual(
    fixture.settings.environmentVariableMerges.filter(
      (merge) => merge.id !== "mangohud-config",
    ),
    defaultEnvironmentVariableMerges.filter(
      (merge) => merge.id !== "mangohud-config",
    ),
  )
})

for (const collection of [
  "launchOptions",
  "environmentVariableMerges",
  "legacy",
]) {
  for (const id of [123, 0, null, "", {}, "123"]) {
    test(`${collection} rejects malformed or duplicate ID ${JSON.stringify(id)} without partial import`, async () => {
      const entries = [
        { id, name: "Malformed", delimiter: "," },
        { id: "123", name: "String ID", delimiter: ":" },
      ]
      if (collection === "legacy") dialog.batchCreateLaunchOptions(entries)
      else dialog.importRecipe({ ...recipe, [collection]: entries })
      const tree = nodes(fixture.modals[0].element)
      assert.ok(tree.includes("Malformed"))
      assert.ok(tree.includes("String ID"))
      await click(tree, "Add to Launch Options")
      assert.equal(fixture.modals[0].closed, false)
      assert.deepEqual(fixture.writes, [])
      assert.equal(fixture.notifications.at(-1).title, "Recipe import failed")
      assert.match(
        fixture.notifications.at(-1).body,
        /IDs must be unique non-empty strings/,
      )
    })
  }
}

for (const legacy of [false, true]) {
  for (const group of [12, false, null]) {
    test(`${legacy ? "legacy batch" : "recipe"} rejects group ${group} without saving any rows`, async () => {
      const entries = [
        { id: "valid", name: "Valid", group: "Graphics" },
        { id: "extra", name: "C", on: "--C", group },
      ]
      if (legacy) dialog.batchCreateLaunchOptions(entries)
      else dialog.importRecipe({ ...recipe, launchOptions: entries })
      const tree = nodes(fixture.modals[0].element)
      await click(tree, "Add to Launch Options")
      assert.deepEqual(fixture.writes, [])
      assert.equal(fixture.modals[0].closed, false)
      assert.equal(fixture.notifications.at(-1).title, "Recipe import failed")
      assert.match(fixture.notifications.at(-1).body, /group/i)
    })
  }
}

test("missing IDs are generated and an empty delimiter is reviewed and preserved", async () => {
  const tree = openRecipe({
    ...recipe,
    launchOptions: [{ name: "New", on: "--new" }],
    environmentVariableMerges: [{ name: "EXAMPLE_FLAGS", delimiter: "" }],
  })
  assert.ok(tree.includes('\"\"'))
  await click(tree, "Add to Launch Options")
  const rule = fixture.settings.environmentVariableMerges.find(
    (merge) => merge.name === "EXAMPLE_FLAGS",
  )
  assert.ok(rule.id)
  assert.ok(fixture.settings.launchOptions[0].id)
  assert.equal(rule.delimiter, "")
})

for (const environmentVariableMerges of [undefined, []]) {
  test(`recipes with ${environmentVariableMerges ? "empty" : "omitted"} merge lists preserve existing rules`, async () => {
    const tree = openRecipe({ ...recipe, environmentVariableMerges })
    assert.ok(
      !tree.some(
        (node) =>
          node?.props?.["aria-label"] === "Environment variable merges to add",
      ),
    )
    await click(tree, "Add to Launch Options")
    expectToast("Recipe imported", "Overlay pack recipe has been imported.")
    assert.deepEqual(
      fixture.settings.environmentVariableMerges,
      defaultEnvironmentVariableMerges,
    )
  })
}

test("an unnamed recipe stays distinct from a single-option import", async () => {
  const tree = openRecipe({ launchOptions: recipe.launchOptions })
  await click(tree, "Add to Launch Options")
  expectToast("Recipe imported", "The recipe has been imported.")
})

test("the legacy array importer still imports options without changing merge rules", async () => {
  dialog.batchCreateLaunchOptions(recipe.launchOptions)
  const tree = nodes(fixture.modals[0].element)
  assert.ok(tree.includes("Launch Options"))
  await click(tree, "Add to Launch Options")
  expectToast("Launch option imported", "Overlay has been imported.")
  assert.equal(fixture.settings.launchOptions[0].id, "overlay")
  assert.deepEqual(
    fixture.settings.environmentVariableMerges,
    defaultEnvironmentVariableMerges,
  )
})

test("confirming a batch of launch options sends a single plural toast", async () => {
  dialog.batchCreateLaunchOptions([...recipe.launchOptions, { name: "Extra" }])
  await click(nodes(fixture.modals[0].element), "Add all without review")
  assert.deepEqual(fixture.notifications, [])
  fixture.modals[1].element.props.onOK()
  await settle()
  assert.equal(fixture.settings.launchOptions.length, 2)
  expectToast("Launch options imported", "2 launch options have been imported.")
})

for (const launchOptions of [undefined, []]) {
  test(`merge-only recipes with ${launchOptions ? "empty" : "omitted"} launch options preserve existing options`, async () => {
    fixture.settings.launchOptions = [
      launchOptionFactory(recipe.launchOptions[0]),
    ]
    const before = structuredClone(fixture.settings.launchOptions)
    const tree = openRecipe({
      name: "Merge rules",
      launchOptions,
      environmentVariableMerges: [
        { id: "custom", name: "CUSTOM_CONFIG", delimiter: ";" },
      ],
    })
    assert.ok(tree.includes("environment variable merges"))
    assert.ok(
      !tree.some(
        (node) => node?.props?.["aria-label"] === "Launch options to add",
      ),
    )
    await click(tree, "Add all without review")
    const confirmation = fixture.modals[1].element
    assert.equal(
      confirmation.props.strTitle,
      "Add all environment variable merges?",
    )
    assert.doesNotMatch(
      confirmation.props.strDescription,
      /Malicious launch options/,
    )
    confirmation.props.onOK()
    await settle()
    expectToast("Recipe imported", "Merge rules recipe has been imported.")
    assert.equal(fixture.writes.length, 1)
    assert.deepEqual(fixture.settings.launchOptions, before)
    assert.deepEqual(fixture.settings.environmentVariableMerges[0], {
      id: "custom",
      name: "CUSTOM_CONFIG",
      delimiter: ";",
    })
  })
}

test("a failed save keeps the review open for retry and a pending save disables both import paths", async () => {
  const tree = openRecipe(recipe)
  const gate = Promise.withResolvers()
  const save = fixture.update
  fixture.update = () => gate.promise
  const busy = await click(tree, "Add to Launch Options")
  assert.equal(button(busy, "Add to Launch Options").props.disabled, true)
  assert.equal(button(busy, "Add all without review").props.disabled, true)
  assert.equal(fixture.modals[0].closed, false)
  assert.deepEqual(fixture.notifications, [])
  gate.reject(new Error("offline"))
  await settle()
  assert.equal(fixture.modals[0].closed, false)
  assert.deepEqual(fixture.notifications, [
    {
      title: "Recipe import failed",
      body: "offline",
      duration: 5000,
      critical: true,
    },
  ])
  fixture.update = save
  await click(nodes(fixture.modals[0].element), "Add to Launch Options")
  assert.equal(fixture.modals[0].closed, true)
  assert.equal(fixture.writes.length, 1)
  assert.equal(fixture.notifications.length, 2)
  assert.equal(fixture.notifications[1].title, "Recipe imported")
  assert.equal(
    fixture.notifications[1].body,
    "Overlay pack recipe has been imported.",
  )
})

test("review text describes both lists when both are present", () => {
  const tree = openRecipe(recipe)
  assert.ok(tree.includes("launch options and environment variable merges"))
})

test("legacy merge settings retain IDs, order, empty delimiters, and app selections under the full property name", () => {
  const legacy = {
    profiles: {
      42: { state: { overlay: true }, originalLaunchOptions: "--original" },
    },
    launchOptions: [launchOptionFactory(recipe.launchOptions[0])],
    envVariableMerges: [
      { id: "custom", name: "CUSTOM_CONFIG", delimiter: "::" },
      { id: "flags", name: "CUSTOM_FLAGS", delimiter: "" },
    ],
  }
  const before = structuredClone(legacy)
  const migrated = normalizeSettings(legacy)
  assert.deepEqual(migrated.environmentVariableMerges, legacy.envVariableMerges)
  assert.deepEqual(migrated.profiles, legacy.profiles)
  assert.deepEqual(migrated.launchOptions, legacy.launchOptions)
  assert.equal(Object.hasOwn(migrated, "envVariableMerges"), false)
  assert.deepEqual(legacy, before)
})

test("canonical merge settings take precedence and explicitly empty lists stay empty", () => {
  const rule = { id: "custom", name: "CUSTOM_CONFIG", delimiter: ";" }
  assert.deepEqual(
    normalizeSettings({ envVariableMerges: [] }).environmentVariableMerges,
    [],
  )
  assert.deepEqual(
    normalizeSettings({
      environmentVariableMerges: [],
      envVariableMerges: [rule],
    }).environmentVariableMerges,
    [],
  )
  assert.deepEqual(
    normalizeSettings({
      environmentVariableMerges: [rule],
      envVariableMerges: [],
    }).environmentVariableMerges,
    [rule],
  )
  for (const settings of [undefined, null, {}])
    assert.deepEqual(
      normalizeSettings(settings).environmentVariableMerges,
      defaultEnvironmentVariableMerges,
    )
})

test("renamed merge editor actions save canonical settings and preserve unrelated data", () => {
  const rule = { id: "custom", name: "CUSTOM_CONFIG", delimiter: "::" }
  fixture.settings = normalizeSettings({
    profiles: { 42: { state: {}, originalLaunchOptions: "--original" } },
    launchOptions: [launchOptionFactory(recipe.launchOptions[0])],
    envVariableMerges: [rule],
  })
  const before = structuredClone(fixture.settings)
  const actions = createEnvironmentVariableMergeActions((mutate) => {
    fixture.settings = produce(fixture.settings, mutate)
  })
  actions.updateEnvironmentVariableMerge(rule, "delimiter", "")
  assert.deepEqual(fixture.settings.environmentVariableMerges, [
    { ...rule, delimiter: "" },
  ])
  const added = { id: "flags", name: "CUSTOM_FLAGS", delimiter: ";" }
  actions.createEnvironmentVariableMerge(added)
  assert.deepEqual(fixture.settings.environmentVariableMerges[0], added)
  actions.deleteEnvironmentVariableMerge(rule.id)
  assert.deepEqual(fixture.settings.environmentVariableMerges, [added])
  assert.deepEqual(fixture.settings.profiles, before.profiles)
  assert.deepEqual(fixture.settings.launchOptions, before.launchOptions)
  assert.equal(Object.hasOwn(fixture.settings, "envVariableMerges"), false)
})
