import { setup } from "launch-options-core/testing/core"
import { settle, startMachine } from "launch-options-core/testing/machine"
import {
  connect,
  recipeImportMachine,
} from "launch-options-core/machines/recipe-import"
import { presetActions } from "./preset-actions-fixture.mjs"
import assert from "node:assert/strict"

import { spawnSync } from "node:child_process"
import { test } from "node:test"

const { launchOptionFactory } = await import("launch-options-core/shared")
const { createLaunchOptionActions } =
  await import("launch-options-core/settings/launch-option-actions")
const {
  prepareRecipeImport,
  parsePreset,
  isPresetSelected,
  reviewPresetRecipe,
} = await import("launch-options-core/app-presets/model")
const { createPresetActions } =
  await import("launch-options-core/app-presets/actions")
const {
  getLaunchOptionState,
  getSelectedValueIdLaunchOptionId,
  normalizeSettings,
} = await import("launch-options-core/utils/settings")
const store = {
  url: "https://example.test/store.json",
  store: {
    name: "Store",
    description: "",
    type: "github",
    github: { repository: "example/recipes", branch: "main" },
  },
}
const recipe = {
  id: "renderer",
  name: "Renderer",
  launchOptions: [
    {
      id: "low",
      name: "Renderer",
      valueId: "render",
      on: "QUALITY=low",
      fallbackValue: true,
    },
    { id: "high", name: "Renderer", valueId: "render", on: "QUALITY=high" },
  ],
}
const presetData = {
  id: "quality",
  name: "Quality",
  description: "",
  author: "Example",
  launchOptions: [{ recipeId: "renderer", launchOptionId: "high" }],
}
const preset = parsePreset(
  presetData,
  `${presetData.id}.json`,
  store,
  "1903340",
)
const original = () => ({
  profiles: { 77: { state: { unrelated: true }, originalLaunchOptions: "" } },
  launchOptions: [
    launchOptionFactory({
      id: "unrelated",
      enableGlobally: true,
      on: "UNRELATED=kept",
    }),
  ],
  environmentVariableMerges: [],
})
function fixture(initial = original()) {
  let settings = initial
  const actions = presetActions(
    () => settings,
    async (next) => {
      settings = normalizeSettings(JSON.parse(JSON.stringify(next)))
    },
  )
  return {
    actions,
    get settings() {
      return settings
    },
    import: async (input = recipe) =>
      actions.savePresetRecipe(
        prepareRecipeImport(input, store, settings).launchOptions.map(
          launchOptionFactory,
        ),
        [],
      ),
  }
}
function runtime(settings, appid) {
  // Import the real runner as a module: resolve only; never invoke its executable entry point.
  const result = spawnSync(
    "python3",
    [
      "-B",
      "-c",
      `import json, sys\nfrom run import get_final_args_details\nsettings, appid = json.loads(sys.stdin.readline())\nsys.argv = ['run.py', '/owned/game']\nprint(json.dumps(get_final_args_details(settings, appid)))`,
    ],
    {
      cwd: new URL("../../../", import.meta.url),
      input: JSON.stringify([settings, appid]) + "\n",
      encoding: "utf8",
      timeout: 10000,
    },
  )
  assert.equal(result.error, undefined)
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

test("preset imports and apply skip an entire hidden dropdown even with old selections", async () => {
  const input = original()
  input.hiddenLaunchOptions = ["value:render"]
  input.profiles[1903340] = { state: { low: true }, originalLaunchOptions: "" }
  const f = fixture(input)
  await f.import()
  const before = structuredClone(f.settings.profiles)
  assert.equal(isPresetSelected(preset, f.settings), false)
  const result = await f.actions.applyAppPreset(preset)
  assert.equal(result.selected, 0)
  assert.equal(result.skipped[0].reason, "hidden")
  assert.deepEqual(f.settings.profiles, before)
  assert.equal(
    getSelectedValueIdLaunchOptionId(f.settings, "1903340", "render"),
    null,
  )
  assert.equal(runtime(f.settings, "1903340")[1].QUALITY, undefined)
})

test("catalog imports update existing IDs across stores and branches while preserving global and app selections", async () => {
  const { produce } = await import("immer")
  const input = {
    id: "renderer",
    name: "Renderer",
    launchOptions: [
      {
        id: "low",
        name: "Quality",
        valueId: "quality",
        on: "QUALITY=low",
        enableGlobally: true,
      },
      { id: "high", name: "Quality", valueId: "quality", on: "QUALITY=high" },
    ],
  }
  let settings = original()
  settings.launchOptions.push(...input.launchOptions.map(launchOptionFactory))
  settings.profiles[77].state = { low: false, high: true, unrelated: true }
  const beforeProfiles = structuredClone(settings.profiles)
  const actions = createLaunchOptionActions((mutate) => {
    settings = produce(settings, mutate)
  })
  const origins = [
    store,
    {
      ...store,
      store: {
        ...store.store,
        github: { ...store.store.github, branch: "other" },
      },
    },
    {
      ...store,
      url: "https://different.test/store.json",
      store: {
        ...store.store,
        github: { repository: "different/recipes", branch: "dev" },
      },
    },
  ]
  for (const [index, origin] of origins.entries()) {
    const changed = {
      ...input,
      launchOptions: input.launchOptions.map((option) => ({
        ...option,
        on: `${option.on}-${index}`,
        enableGlobally: option.id === "high",
      })),
    }
    const prepared = prepareRecipeImport(changed, origin)
    actions.batchCreateLaunchOptions(
      prepared.launchOptions.map(launchOptionFactory),
    )
    assert.equal(settings.launchOptions.length, 3)
    assert.equal(
      settings.launchOptions.find((option) => option.id === "low").on,
      `QUALITY=low-${index}`,
    )
    assert.equal(
      settings.launchOptions.find((option) => option.id === "low").valueId,
      "quality",
    )
    assert.equal(
      settings.launchOptions.find((option) => option.id === "low")
        .enableGlobally,
      true,
    )
    assert.equal(
      settings.launchOptions.find((option) => option.id === "high")
        .enableGlobally,
      false,
    )
    assert.deepEqual(settings.profiles, beforeProfiles)
    assert.equal(
      getSelectedValueIdLaunchOptionId(settings, "77", "quality"),
      "high",
    )
    assert.equal(
      getSelectedValueIdLaunchOptionId(settings, "99999", "quality"),
      "low",
    )
    const otherPreset = parsePreset(
      {
        id: "high",
        name: "High",
        author: "Example",
        description: "",
        launchOptions: [{ recipeId: "renderer", launchOptionId: "high" }],
      },
      "high.json",
      store,
      "77",
    )
    assert.equal(isPresetSelected(otherPreset, settings), true)
  }
})

test("preset recipe recovery reuses imports from another store without adding controls or resetting app choices", async () => {
  const f = fixture()
  await f.import()
  await f.actions.applyAppPreset(preset)
  const beforeProfiles = structuredClone(f.settings.profiles)
  const beforeIds = f.settings.launchOptions.map((option) => option.id).sort()
  const otherStore = {
    ...store,
    url: "https://different.test/store.json",
    store: {
      ...store.store,
      github: { ...store.store.github, branch: "other" },
    },
  }
  const changed = {
    ...recipe,
    launchOptions: recipe.launchOptions.map((option) => ({
      ...option,
      on: `${option.on} UPDATED=1`,
    })),
  }
  await f.actions.savePresetRecipe(
    prepareRecipeImport(changed, otherStore, f.settings).launchOptions.map(
      launchOptionFactory,
    ),
    [],
  )
  assert.deepEqual(
    f.settings.launchOptions.map((option) => option.id).sort(),
    beforeIds,
  )
  assert.deepEqual(f.settings.profiles, beforeProfiles)
  assert.equal(isPresetSelected(preset, f.settings), true)
  assert.ok(
    f.settings.launchOptions
      .filter((option) => option.source)
      .every((option) => option.on.endsWith("UPDATED=1")),
  )
})

test("preset fixture import leaves effective UI selections inert for current, unrelated and future apps through reimport", async () => {
  const f = fixture()
  await f.import()
  for (const appid of ["1903340", "77", "99999"]) {
    for (const option of f.settings.launchOptions.filter((o) => o.source)) {
      assert.equal(
        getLaunchOptionState(f.settings, appid, option.id),
        false,
        `${appid}: ${option.source.launchOptionId}`,
      )
      if (option.valueId)
        assert.equal(
          getSelectedValueIdLaunchOptionId(f.settings, appid, option.valueId),
          null,
        )
    }
  }
  assert.equal(isPresetSelected(preset, f.settings), false)
  await f.actions.applyAppPreset(preset)
  assert.equal(isPresetSelected(preset, f.settings), true)
  const selected = f.settings.profiles[1903340]
  await f.import()
  assert.deepEqual(f.settings.profiles[1903340], selected)
  assert.equal(isPresetSelected(preset, f.settings), true)
  for (const option of f.settings.launchOptions.filter((o) => o.source))
    assert.equal(getLaunchOptionState(f.settings, "99999", option.id), false)
  assert.deepEqual(f.settings.profiles[77], original().profiles[77])
  assert.equal(
    f.settings.launchOptions.find((o) => o.id === "unrelated").enableGlobally,
    true,
  )
})

test("real runtime receives no preset default contributions until explicit selection and keeps other apps inert after reimport", async () => {
  const f = fixture()
  await f.import()
  for (const appid of ["1903340", "77", "99999"])
    assert.deepEqual(runtime(f.settings, appid), [
      ["/owned/game"],
      { UNRELATED: "kept" },
    ])
  await f.actions.applyAppPreset(preset)
  assert.equal(runtime(f.settings, "1903340")[1].QUALITY, "high")
  await f.import()
  assert.equal(runtime(f.settings, "1903340")[1].QUALITY, "high")
  assert.deepEqual(runtime(f.settings, "99999"), [
    ["/owned/game"],
    { UNRELATED: "kept" },
  ])
  const globalChoice = f.settings.launchOptions.find(
    (o) => o.source?.launchOptionId === "high",
  )
  globalChoice.enableGlobally = true
  await f.import()
  assert.equal(getLaunchOptionState(f.settings, "99999", globalChoice.id), true)
  assert.equal(
    runtime(f.settings, "99999")[1].QUALITY,
    "high",
    "explicit global selection still works and survives reimport",
  )
})

test("preset reimport preserves existing ordinary global and implicit defaults including a group without a fallback", async () => {
  for (const mode of ["global", "fallback", "first"]) {
    const initialRecipe = {
      id: "legacy",
      name: "Legacy",
      launchOptions: [
        {
          id: "a",
          valueId: "quality",
          on: "QUALITY=a",
          enableGlobally: mode === "global",
          fallbackValue: mode === "fallback",
        },
        { id: "b", valueId: "quality", on: "QUALITY=b" },
      ],
    }
    const initial = original()
    initial.launchOptions.push(
      ...prepareRecipeImport(initialRecipe, store).launchOptions.map(
        launchOptionFactory,
      ),
    )
    const f = fixture(initial)
    const before = runtime(f.settings, "99999")
    const selected = getSelectedValueIdLaunchOptionId(
      f.settings,
      "99999",
      f.settings.launchOptions[1].valueId,
    )
    await f.import({
      ...initialRecipe,
      launchOptions: [
        { ...initialRecipe.launchOptions[0], fallbackValue: false },
        { ...initialRecipe.launchOptions[1], fallbackValue: true },
        {
          id: "new",
          valueId: "quality",
          on: "QUALITY=new",
          fallbackValue: true,
        },
      ],
    })
    assert.equal(
      getSelectedValueIdLaunchOptionId(
        f.settings,
        "99999",
        f.settings.launchOptions.find((o) => o.source).valueId,
      ),
      selected,
      mode,
    )
    assert.deepEqual(runtime(f.settings, "99999"), before, mode)
  }
})

test("preset recovery cannot promote a moved option ahead of an implicit dropdown default", async () => {
  const initial = original()
  initial.profiles[42] = { state: {}, originalLaunchOptions: "" }
  initial.launchOptions.push(
    launchOptionFactory({ id: "a", on: "QUALITY=a" }),
    launchOptionFactory({ id: "b", valueId: "quality", on: "QUALITY=b" }),
  )
  const f = fixture(initial)
  const recovery = {
    id: "renderer",
    name: "Renderer",
    launchOptions: [
      { id: "a", valueId: "quality", on: "QUALITY=a", fallbackValue: true },
      { id: "missing", on: "RENDERER=1" },
    ],
  }
  const apps = ["42", "77", "99999"]
  const before = apps.map((id) => runtime(f.settings, id))
  for (let attempt = 0; attempt < 2; attempt++) {
    await f.import(recovery)
    assert.deepEqual(f.settings.profiles, initial.profiles)
    assert.equal(
      f.settings.launchOptions.find((item) => item.id === "a").valueId,
      "quality",
    )
    for (const [index, id] of apps.entries()) {
      assert.equal(
        getSelectedValueIdLaunchOptionId(f.settings, id, "quality"),
        "b",
      )
      assert.equal(getLaunchOptionState(f.settings, id, "missing"), false)
      assert.deepEqual(runtime(f.settings, id), before[index])
    }
  }
  const selection = parsePreset(
    {
      ...presetData,
      launchOptions: [{ recipeId: "renderer", launchOptionId: "a" }],
    },
    `${presetData.id}.json`,
    store,
    "42",
  )
  await f.actions.applyAppPreset(selection)
  assert.equal(
    getSelectedValueIdLaunchOptionId(f.settings, "42", "quality"),
    "a",
  )
  assert.equal(
    getSelectedValueIdLaunchOptionId(f.settings, "77", "quality"),
    "b",
  )
})

async function recoveryFixture(t, options, states, launchOptions) {
  const { platform, settings } = setup(t)
  platform.data = {
    launchOptions: options.map(launchOptionFactory),
    profiles: Object.fromEntries(
      Object.entries(states).map(([id, state]) => [
        id,
        { state, originalLaunchOptions: "" },
      ]),
    ),
    environmentVariableMerges: [],
  }
  await settings.load()
  const actions = createPresetActions(settings.update, {
    toProfileKey: (id) => id,
  })
  const input = { id: "renderer", name: "Renderer", launchOptions }
  return {
    actions,
    async recover() {
      const current = settings.store.state
      const validate = reviewPresetRecipe(launchOptions, current)
      const notices = []
      const review = startMachine(t, recipeImportMachine, connect, {
        settings,
        initialRecipe: prepareRecipeImport(input, store, current),
        inlineResult: true,
        onNotify: (notice) => notices.push(notice),
        save: (rows, merges) =>
          actions.savePresetRecipe(rows, merges, validate),
      })
      review.api().submit()
      await settle()
      await settings.flush()
      await settle()
      assert.equal(review.api().state, "closed", review.api().error)
      assert.deepEqual(notices, [
        {
          tone: "success",
          title: "Recipe imported",
          body: "Renderer recipe has been imported.",
        },
      ])
      await settings.load()
      const saved = settings.store.state
      assert.deepEqual(
        saved.launchOptions.map((item) => item.id).sort(),
        launchOptions.map((item) => item.id).sort(),
      )
      return saved
    },
  }
}

for (const name of ["FPS", "Show FPS"]) {
  for (const [move, destination] of [
    ["chain", "render"],
    ["swap", "quality"],
    ["empty", ""],
    ["join", "fps"],
  ]) {
    test(`reviewed preset dropdown ${move} preserves defaults through reimport (${name})`, async (t) => {
      const a = {
        id: "a",
        name,
        valueId: "quality",
        on: "A=1",
        fallbackValue: name === "FPS",
      }
      const b = { id: "b", name: "Graphics", valueId: "fps", on: "B=1" }
      const f = await recoveryFixture(
        t,
        [a, b],
        { 42: {}, 77: { other: true }, 99: { a: false } },
        [
          { ...a, valueId: "fps" },
          { ...b, valueId: destination },
          { id: "missing", name: "Memory", on: "M=1" },
        ],
      )
      for (let attempt = 0; attempt < 2; attempt++) {
        const saved = await f.recover()
        const moved = saved.launchOptions.find((item) => item.id === "a")
        assert.equal(moved.valueId, "fps")
        assert.equal(moved.fallbackValue, move !== "join" && a.fallbackValue)
        for (const id of ["42", "77", "99", "99999"]) {
          assert.equal(
            getLaunchOptionState(saved, id, "a"),
            move !== "join" && id !== "99",
          )
          assert.equal(getLaunchOptionState(saved, id, "b"), !!destination)
          assert.equal(getLaunchOptionState(saved, id, "missing"), false)
        }
      }
    })
  }

  for (const destination of ["sole value", "new", "existing", "renamed"]) {
    test(`reviewed preset converts ${name} without enabling it or carrying Off across (${destination})`, async (t) => {
      const a = { id: "a", name, on: "DXVK_HUD=fps" }
      const b = {
        id: "b",
        name: "Graphics",
        on: "DXVK_HUD=devinfo",
        valueId: "hud",
      }
      const missing = {
        id: "missing",
        name: "Memory",
        on: "DXVK_HUD=memory",
        valueId: destination === "sole value" ? "" : "hud",
      }
      const populated = destination === "existing" || destination === "renamed"
      const f = await recoveryFixture(
        t,
        populated
          ? [a, { ...b, valueId: destination === "renamed" ? "old" : "hud" }]
          : [a],
        {
          42: {},
          77: { a: false },
          88: populated ? { a: false, b: true } : { a: true },
          99: populated ? { b: false } : {},
        },
        [{ ...a, valueId: "hud" }, missing, ...(populated ? [b] : [])],
      )
      const selection = parsePreset(
        {
          ...presetData,
          launchOptions: [{ recipeId: "renderer", launchOptionId: "missing" }],
        },
        `${presetData.id}.json`,
        store,
        "42",
      )
      for (let attempt = 0; attempt < 2; attempt++) {
        const saved = await f.recover()
        const selected = (id) =>
          getSelectedValueIdLaunchOptionId(saved, id, "hud")
        const inherited = populated ? "b" : null
        assert.equal(isPresetSelected(selection, saved), attempt === 1)
        assert.equal(
          selected("42"),
          attempt && missing.valueId ? "missing" : inherited,
        )
        assert.equal(selected("77"), inherited)
        assert.equal(selected("88"), populated ? "b" : "a")
        assert.equal(selected("99"), null)
        assert.equal(selected("99999"), inherited)
        assert.equal(
          runtime(saved, "77")[1].DXVK_HUD,
          populated ? "devinfo" : undefined,
        )
        if (!attempt) await f.actions.applyAppPreset(selection)
      }
    })
  }
}

test("new preset boolean off commands remain inert while ordinary boolean off semantics are unchanged", async () => {
  const f = fixture()
  await f.import({
    id: "off",
    name: "Off",
    launchOptions: [{ id: "switch", on: "SWITCH=on", off: "SWITCH=off" }],
  })
  assert.deepEqual(runtime(f.settings, "99999"), [
    ["/owned/game"],
    { UNRELATED: "kept" },
  ])
  const option = f.settings.launchOptions.find((o) => o.source)
  const explicit = structuredClone(f.settings)
  explicit.profiles[77].state[option.id] = false
  assert.equal(runtime(explicit, "77")[1].SWITCH, "off")
  const ordinary = original()
  ordinary.launchOptions.push(
    launchOptionFactory({ id: "switch", off: "SWITCH=off" }),
  )
  assert.equal(runtime(ordinary, "99999")[1].SWITCH, "off")
})

test("ordinary batch imports retain legacy fallback behavior without a marker", () => {
  let settings = original()
  createLaunchOptionActions((mutate) =>
    mutate(settings),
  ).batchCreateLaunchOptions([
    launchOptionFactory({
      id: "default",
      valueId: "ordinary",
      fallbackValue: true,
      on: "ORDINARY=default",
    }),
    launchOptionFactory({
      id: "other",
      valueId: "ordinary",
      on: "ORDINARY=other",
    }),
  ])
  assert.equal(
    getSelectedValueIdLaunchOptionId(settings, "99999", "ordinary"),
    "default",
  )
  assert.equal(runtime(settings, "99999")[1].ORDINARY, "default")
})

test("ordinary reviewed reimports retain the inert policy of already preset-imported controls", async () => {
  const f = fixture()
  await f.import()
  const settings = structuredClone(f.settings)
  const updatedRecipe = {
    ...recipe,
    launchOptions: [
      {
        ...recipe.launchOptions.find((o) => o.valueId),
        id: "new-remote-choice",
        on: "NEW_CHOICE=bad",
      },
      ...recipe.launchOptions,
    ],
  }
  createLaunchOptionActions((mutate) =>
    mutate(settings),
  ).batchCreateLaunchOptions(
    prepareRecipeImport(updatedRecipe, store, settings)
      .launchOptions.map(launchOptionFactory)
      .map(({ requireExplicitSelection, ...option }) => option),
  )
  assert.deepEqual(runtime(settings, "99999"), [
    ["/owned/game"],
    { UNRELATED: "kept" },
  ])
  for (const option of settings.launchOptions.filter((o) => o.source))
    assert.equal(getLaunchOptionState(settings, "99999", option.id), false)
})

test("preset recovery preserves entire globally protected definitions and app state while importing unrelated controls", async () => {
  const source = {
    id: "protected",
    name: "Protected",
    launchOptions: [
      {
        id: "global",
        name: "Global",
        on: "GLOBAL=original",
        off: "GLOBAL=off",
        enableGlobally: true,
      },
      {
        id: "low",
        name: "Quality",
        valueId: "quality",
        valueName: "Low",
        on: "QUALITY=low",
        fallbackValue: true,
        enableGlobally: true,
      },
      {
        id: "high",
        name: "Quality",
        valueId: "quality",
        valueName: "High",
        on: "QUALITY=high",
        fallbackValue: true,
      },
    ],
  }
  const initial = original()
  const protectedOptions = prepareRecipeImport(source, store).launchOptions.map(
    launchOptionFactory,
  )
  initial.launchOptions.push(...protectedOptions)
  initial.profiles[77].state[protectedOptions[0].id] = false
  initial.profiles[77].state[protectedOptions[2].id] = true
  const f = fixture(initial)
  const before = structuredClone(f.settings)
  const changed = {
    ...source,
    launchOptions: [
      ...source.launchOptions.map((o) => ({
        ...o,
        name: "Remote changed",
        valueId: "moved-group",
        on: "CHANGED=bad",
        fallbackValue: false,
      })),
      { id: "new-choice", name: "Quality", valueId: "quality", on: "NEW=bad" },
      { id: "available", name: "Available", on: "AVAILABLE=1" },
    ],
  }
  const reviewed = prepareRecipeImport(changed, store, f.settings)
  for (const existing of protectedOptions)
    assert.deepEqual(
      reviewed.launchOptions.find((o) => o.id === existing.id),
      existing,
      "review must reflect unchanged protected definitions",
    )
  // The final save boundary must protect globals even if a stale review prepared
  // the incoming definitions before global preferences changed.
  await f.actions.savePresetRecipe(
    prepareRecipeImport(changed, store).launchOptions.map(launchOptionFactory),
    [],
  )
  for (const existing of protectedOptions)
    assert.deepEqual(
      f.settings.launchOptions.find((o) => o.id === existing.id),
      existing,
    )
  assert.equal(
    f.settings.launchOptions.some(
      (o) => o.source?.launchOptionId === "new-choice",
    ),
    false,
  )
  assert.equal(
    f.settings.launchOptions.some(
      (o) => o.source?.launchOptionId === "available",
    ),
    true,
  )
  assert.deepEqual(f.settings.profiles, before.profiles)
  assert.deepEqual(
    f.settings.launchOptions.find((o) => o.id === "unrelated"),
    before.launchOptions[0],
  )
  assert.deepEqual(runtime(f.settings, "99999"), runtime(before, "99999"))
  assert.deepEqual(runtime(f.settings, "77"), runtime(before, "77"))
})

test("preset import rechecks global protection when a queued edit rolls back", async (t) => {
  const { platform, settings, events, store } = setup(t)
  platform.data = original()
  await settings.load()
  const save = platform.saveSettings
  const gate = Promise.withResolvers()
  platform.saveSettings = async () => {
    platform.saveSettings = save
    await gate.promise
  }
  const rejected = assert.rejects(
    settings.update((draft) => {
      draft.launchOptions[0].enableGlobally = false
    }),
    /failed/,
  )
  const queued = createPresetActions(settings.update, store).savePresetRecipe(
    [
      launchOptionFactory({ id: "unrelated", on: "--foreign" }),
      launchOptionFactory({ id: "new", on: "--new" }),
    ],
    [],
  )
  assert.equal(
    settings.store.state.launchOptions.find(
      (option) => option.id === "unrelated",
    ).on,
    "--foreign",
  )
  gate.reject(new Error("failed"))
  await Promise.all([rejected, queued])
  assert.equal(
    platform.data.launchOptions.find((option) => option.id === "unrelated").on,
    "UNRELATED=kept",
  )
  assert.equal(
    platform.data.launchOptions.find((option) => option.id === "unrelated")
      .enableGlobally,
    true,
  )
  assert.equal(
    platform.data.launchOptions.find((option) => option.id === "new")
      .requireExplicitSelection,
    true,
  )
  assert.deepEqual(platform.data.profiles, original().profiles)
  assert.deepEqual(events, ["save"])
})
