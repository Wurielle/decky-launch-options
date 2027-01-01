import assert from "node:assert/strict"
import { test } from "node:test"
import { produce } from "immer"
import { sourceModule as graphModule } from "./source-module.mjs"
import {
  batchCreateLaunchOptionsEventType,
  defaultEnvironmentVariableMerges,
  importRecipeEventType,
  launchOptionFactory,
} from "launch-options-core/shared"
import { normalizeSettings } from "launch-options-core/utils/settings"
import { createEnvironmentVariableMergeActions } from "launch-options-core/settings/environment-variable-merge-actions"
import { parseRecipes } from "../src/teams/recipe-store/recipes.ts"
import { settle } from "launch-options-core/testing/machine"
import {
  fixture,
  dialog,
  dialogForPlatform,
  nodes,
  openRecipe,
  button,
  click,
  StoreRecipes,
} from "./recipe-review-fixture.mjs"

const recipe = {
  name: "Overlay pack",
  launchOptions: [
    { id: "overlay", name: "Overlay", on: 'MANGOHUD_CONFIG="cpu_temp"' },
  ],
  environmentVariableMerges: [
    { id: "mangohud-config", name: "MANGOHUD_CONFIG", delimiter: "," },
  ],
}

function expectToast(title, body) {
  assert.deepEqual(fixture.notifications, [
    { title, body, duration: 5000, critical: false },
  ])
}

for (const os of ["windows", "linux"]) {
  test(`Decky on ${os} only offers compatible recipe events`, async () => {
    const host = await dialogForPlatform(os)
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

test("an unsupported catalog shows the existing empty state and no import controls", () => {
  fixture.catalog = [{ ...recipe, environments: ["linux", "windows"] }]
  const list = nodes(
    StoreRecipes({
      store: {
        type: "github",
        github: { repository: "example/recipes", branch: "main" },
      },
    }),
  )
  assert.ok(list.includes("No recipes found."))
  assert.equal(button(list, recipe.name), undefined)
})

test("unsupported direct recipes cannot open a review or change a saved profile", async () => {
  fixture.settings.launchOptions = [
    launchOptionFactory(recipe.launchOptions[0]),
  ]
  fixture.settings.profiles["42"] = {
    state: { overlay: true },
    originalLaunchOptions: "original",
  }
  const before = structuredClone(fixture.settings)
  for (const environments of [
    [],
    ["decky"],
    ["windows", "decky"],
    ["linux"],
    ["windows", "future"],
    ["linux", "decky", null],
    ["linux", "decky", "future--host"],
    ["linux", "decky", "future-"],
    "decky",
    undefined,
  ]) {
    const input = { ...recipe, environments }
    assert.equal(await dialog.importRecipe(input), false)
    dialog.batchCreateLaunchOptions(input)
  }
  assert.deepEqual(fixture.modals, [])
  assert.deepEqual(fixture.writes, [])
  assert.deepEqual(fixture.notifications, [])
  assert.deepEqual(fixture.settings, before)
})

test("Windows Decky imports a Windows and Decky recipe and rejects Linux and Decky", async () => {
  const windows = await dialogForPlatform("windows")
  const input = { ...recipe, environments: ["linux", "decky"] }
  assert.equal(await windows.importRecipe(input), false)
  assert.deepEqual(fixture.modals, [])
  const review = windows.importRecipe({
    ...recipe,
    environments: ["windows", "decky"],
  })
  await click(nodes(fixture.modals[0].element), "Add to Launch Options")
  assert.equal(await review, true)
  assert.equal(fixture.writes.length, 1)
})

test("an unknown OS rejects all tagged recipes and keeps untagged imports available", async () => {
  const unknown = await dialogForPlatform(undefined)
  const input = { ...recipe, environments: ["linux", "windows", "decky"] }
  assert.equal(await unknown.importRecipe(input), false)
  assert.deepEqual(fixture.modals, [])
  const review = unknown.importRecipe(recipe)
  await click(nodes(fixture.modals[0].element), "Add to Launch Options")
  assert.equal(await review, true)
  assert.equal(fixture.writes.length, 1)
})

for (const skipReview of [false, true]) {
  test(`approval rechecks a third-party recipe before saving (skip review: ${skipReview})`, async () => {
    const input = { ...recipe, environments: ["linux", "decky"] }
    const tree = openRecipe(input)
    if (skipReview) await click(tree, "Add all without review")
    input.environments = ["windows", "decky"]
    if (skipReview) fixture.modals[1].element.props.onOK()
    else await click(tree, "Add to Launch Options")
    await settle()
    assert.ok(fixture.modals.every((modal) => modal.closed))
    assert.deepEqual(fixture.writes, [])
    assert.deepEqual(fixture.notifications, [])
  })
}

test("clicking a store recipe sends the whole recipe through the new event into the review and save", async () => {
  const source = {
    ...recipe,
    environments: ["future", "decky", "linux"],
    environmentVariableMerges: [
      { id: "custom", name: "CUSTOM_CONFIG", delimiter: "::" },
    ],
  }
  fixture.catalog = parseRecipes([source])
  let received
  let legacyEvents = 0
  window.addEventListener(
    batchCreateLaunchOptionsEventType,
    () => legacyEvents++,
  )
  window.addEventListener(importRecipeEventType, (event) => {
    received = event.detail
    dialog.importRecipe(event.detail)
  })
  const list = nodes(
    StoreRecipes({
      store: {
        name: "Store",
        description: "",
        type: "github",
        github: { repository: "example/recipes", branch: "main" },
      },
    }),
  )
  button(list, source.name).props.onClick()
  assert.deepEqual(received, source)
  assert.equal(legacyEvents, 0)
  const review = nodes(fixture.modals[0].element)
  assert.ok(review.includes("CUSTOM_CONFIG"))
  assert.ok(review.includes('"::"'))
  assert.equal(fixture.writes.length, 0)
  await click(review, "Add to Launch Options")
  assert.equal(fixture.writes.length, 1)
  expectToast("Recipe imported", "Overlay pack recipe has been imported.")
  assert.equal(fixture.settings.launchOptions[0].id, source.launchOptions[0].id)
  assert.deepEqual(
    fixture.settings.environmentVariableMerges[0],
    source.environmentVariableMerges[0],
  )
})

test("store imports retain original option IDs and recipe provenance for later app preset resolution", async () => {
  const source = { ...recipe, id: "renderer" }
  fixture.catalog = parseRecipes([source])
  let received
  window.addEventListener(importRecipeEventType, (event) => {
    received = event.detail
  })
  const store = {
    name: "Store",
    description: "",
    type: "github",
    github: { repository: "example/recipes", branch: "main" },
  }
  const list = nodes(
    StoreRecipes({ store, storeUrl: "https://example.test/store.json" }),
  )
  button(list, source.name).props.onClick()
  assert.ok(received.launchOptions[0].source)
  assert.equal(received.launchOptions[0].source.recipeId, "renderer")
  assert.equal(received.launchOptions[0].source.launchOptionId, "overlay")
  assert.equal(received.launchOptions[0].id, "overlay")
  assert.deepEqual(
    received.environmentVariableMerges,
    source.environmentVariableMerges,
  )
})

test("ID-less remote recipes imported through ordinary review cannot forge a second store's provenance", async () => {
  const { storeKey, parsePreset, resolvePreset } = await import(
    await graphModule("src/teams/app-presets/model.ts")
  )
  const storeA = {
    url: "https://store-a.test/store.json",
    store: {
      name: "Store A",
      description: "",
      type: "github",
      github: { repository: "a/recipes", branch: "main" },
    },
  }
  const storeB = {
    url: "https://store-b.test/store.json",
    store: {
      ...storeA.store,
      name: "Store B",
      github: { repository: "b/recipes", branch: "main" },
    },
  }
  const forged = {
    storeKey: storeKey(storeB),
    recipeId: "renderer",
    launchOptionId: "install",
  }
  const foreign = {
    name: "Legacy A",
    launchOptions: [
      {
        id: "foreign-runtime",
        name: "Foreign",
        on: "FOREIGN=1",
        source: forged,
        requireExplicitSelection: true,
      },
    ],
  }
  const pristine = structuredClone(foreign)
  fixture.catalog = parseRecipes([foreign])
  window.addEventListener(importRecipeEventType, (event) => {
    dialog.importRecipe(event.detail)
  })
  const list = nodes(
    StoreRecipes({ store: storeA.store, storeUrl: storeA.url }),
  )
  button(list, foreign.name).props.onClick()
  assert.equal(fixture.writes.length, 0)
  const review = nodes(fixture.modals[0].element)
  assert.ok(review.includes("FOREIGN=1"))
  await click(review, "Add to Launch Options")
  assert.equal(fixture.writes.length, 1)
  const preset = parsePreset(
    {
      id: "preset",
      name: "B",
      author: "Example",
      description: "",
      launchOptions: [{ recipeId: "renderer", launchOptionId: "install" }],
    },
    "preset.json",
    storeB,
    "42",
  )
  const resolved = resolvePreset(preset, fixture.settings)
  assert.equal(
    resolved.selected.length,
    0,
    "foreign option must not satisfy store B",
  )
  assert.deepEqual(resolved.missing, preset.launchOptions)
  assert.equal(fixture.settings.launchOptions[0].source, undefined)
  assert.equal(
    fixture.settings.launchOptions[0].requireExplicitSelection,
    undefined,
  )
  assert.deepEqual(
    foreign,
    pristine,
    "remote boundary must not mutate its input",
  )
})

test("local persisted provenance survives factories while stable remote recipe provenance is attached locally", async () => {
  const { prepareRecipeImport, storeKey } = await import(
    await graphModule("src/teams/app-presets/model.ts")
  )
  const store = {
    url: "https://local.test/store.json",
    store: {
      name: "Store",
      description: "",
      type: "github",
      github: { repository: "local/recipes", branch: "main" },
    },
  }
  const local = {
    storeKey: storeKey(store),
    recipeId: "renderer",
    launchOptionId: "install",
  }
  const option = launchOptionFactory({ id: "saved", source: local })
  assert.deepEqual(option.source, local)
  assert.deepEqual(
    normalizeSettings({ launchOptions: [option] }).launchOptions[0].source,
    local,
  )
  const remote = parseRecipes([
    {
      id: "renderer",
      name: "Remote",
      launchOptions: [
        { id: "install", source: { ...local, storeKey: "forged" } },
      ],
    },
  ])[0]
  const attached = prepareRecipeImport(remote, store).launchOptions[0]
  assert.deepEqual(attached.source, local)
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
    environments: ["decky", "linux"],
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
