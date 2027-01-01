import assert from "node:assert/strict"
import test from "node:test"

import { recipeImportMachine, connect } from "../src/machines/recipe-import.ts"
import { launchOptionFactory, profileFactory } from "../src/shared.ts"
import { createLaunchOptionActions } from "../src/settings/launch-option-actions.ts"
import { resolveLaunchOptions } from "../src/utils/launch-options.ts"
import { normalizeSettings } from "../src/utils/settings.ts"
import { profileKey, setup } from "./core-fixture.mjs"
import { settle, startMachine } from "./machine-fixture.mjs"

async function review(t, existing, incoming) {
  const { platform, settings } = setup(t)
  platform.data.launchOptions = existing.map(launchOptionFactory)
  platform.data.profiles = {
    [profileKey]: profileFactory({ state: { b: true } }),
  }
  await settings.load()
  const { api } = startMachine(t, recipeImportMachine, connect, { settings })
  api().open(incoming)
  await settle()
  return { api, platform, settings }
}

const globalIds = (options) =>
  options
    .filter((item) => item.enableGlobally)
    .map((item) => item.id)
    .sort()

test("batch import rejects malformed groups before changing settings", () => {
  const draft = {
    launchOptions: [],
    profiles: {},
    environmentVariableMerges: [],
  }
  const actions = createLaunchOptionActions((recipe) => recipe(draft))
  for (const group of [null, 123, false, {}, []]) {
    assert.throws(
      () =>
        actions.batchCreateLaunchOptions([
          launchOptionFactory({ id: "valid" }),
          { ...launchOptionFactory({ id: "invalid" }), group },
        ]),
      /group/i,
    )
    assert.deepEqual(draft.launchOptions, [])
  }
})

for (const skipReview of [false, true]) {
  test(`reimport detaches a global without losing Off via ${skipReview ? "Add all" : "review"}`, async (t) => {
    const a = { id: "a", valueId: "quality", on: "--a", enableGlobally: true }
    const b = { id: "b", valueId: "quality", on: "--b" }
    const { api, settings, platform } = await review(
      t,
      skipReview ? [b, a] : [a, b],
      [{ id: "a", on: "--new" }],
    )
    const { actions } = settings
    actions.setAppLaunchOptionState("off", "a", false)
    await settings.flush()
    assert.equal(api().hasGlobalOptions, true)
    if (skipReview) {
      api().requestAddAllWithoutReview()
      await settle()
      api().confirm()
    } else api().submit()
    await settle()
    assert.equal(api().state, "closed")
    await settings.load()
    assert.deepEqual(platform.data.profiles.off.state, { a: false, b: false })
    assert.deepEqual(platform.data.profiles[profileKey].state, { b: true })
    assert.equal(actions.getAppLaunchOptionState("off", "a"), false)
    assert.equal(actions.getAppLaunchOptionState("off", "b"), false)
    assert.deepEqual(actions.getAppActiveGlobalLaunchOptions("off"), [])
    assert.deepEqual(
      actions.getAppActiveGlobalLaunchOptions("fresh").map((item) => item.on),
      ["--new"],
    )
  })
}

for (const existingB of [true, false]) {
  test(`partial import of a ${existingB ? "local" : "new"} value keeps the omitted global sibling in preview and on disk`, async (t) => {
    const b = { id: "b", valueId: "mode" }
    const { api, settings, platform } = await review(
      t,
      [
        { id: "a", valueId: "mode", enableGlobally: true },
        ...(existingB ? [b] : []),
        // Do not repair unrelated existing user data as part of this import.
        { id: "x", valueId: "other", enableGlobally: true },
        { id: "y", valueId: "other", enableGlobally: true },
      ],
      [{ ...b, on: "--new", enableGlobally: true }],
    )
    assert.equal(api().launchOptions[0].enableGlobally, false)
    assert.equal(api().hasGlobalOptions, false)
    api().submit()
    await settle()
    assert.equal(api().state, "closed")
    const { launchOptions, profiles } = platform.data
    assert.deepEqual(globalIds(launchOptions), ["a", "x", "y"])
    assert.equal(launchOptions.find((item) => item.id === "b").on, "--new")
    assert.equal(
      settings.actions.getAppLaunchOptionState("unconfigured", "a"),
      true,
    )
    assert.equal(
      settings.actions.getAppLaunchOptionState(profileKey, "b"),
      true,
    )
    assert.deepEqual(profiles[profileKey].state, { b: true })
  })
}

test("recipe membership changes transfer Off only when an original sibling survives", async (t) => {
  const { api, platform, settings } = await review(
    t,
    [
      { id: "a", valueId: "quality" },
      { id: "b", valueId: "quality" },
      { id: "c", valueId: "other" },
      { id: "d", valueId: "size" },
      { id: "e", valueId: "size" },
    ],
    [
      { id: "a", valueId: "other" },
      { id: "d", valueId: "renamed" },
      { id: "e", valueId: "renamed" },
    ],
  )
  const { actions } = settings
  actions.setAppLaunchOptionState("off", "b", false)
  actions.setAppLaunchOptionState("off", "e", false)
  actions.setAppLaunchOptionState("both", "a", false)
  actions.setAppLaunchOptionState("both", "c", false)
  await settings.flush()
  api().submit()
  await settle()
  assert.equal(api().state, "closed")
  await settings.load()
  assert.equal(actions.getAppLaunchOptionState("off", "b"), false)
  assert.equal(actions.getAppLaunchOptionState("off", "c"), true)
  assert.equal(actions.getAppLaunchOptionState("off", "d"), false)
  assert.equal(actions.getAppLaunchOptionState("off", "e"), false)
  assert.deepEqual(platform.data.profiles.both.state, { b: false, c: false })
  assert.deepEqual(platform.data.profiles[profileKey].state, { b: true })
})

test("a moved global frees its old group but cannot displace the destination's retained selection", async (t) => {
  const { api, platform } = await review(
    t,
    [
      { id: "a", valueId: "mode", enableGlobally: true },
      { id: "x", valueId: "other", enableGlobally: true },
    ],
    [
      { id: "a", valueId: "other" },
      { id: "b", valueId: "mode", enableGlobally: true },
      { id: "c", valueId: "mode", enableGlobally: true },
      { id: "toggle", enableGlobally: true },
    ],
  )
  assert.deepEqual(globalIds(api().launchOptions), ["b", "toggle"])
  api().submit()
  await settle()
  assert.deepEqual(globalIds(platform.data.launchOptions), ["b", "toggle", "x"])
})

test("a partial import cannot replay a reviewed global against a restored omitted sibling", async (t) => {
  const { api, platform, settings } = await review(
    t,
    [{ id: "a", valueId: "mode", enableGlobally: true }],
    [{ id: "b", valueId: "mode", enableGlobally: true }],
  )
  const save = platform.saveSettings
  const gate = Promise.withResolvers()
  platform.saveSettings = () => gate.promise
  settings.actions.deleteLaunchOption("a")
  await settle()
  assert.equal(api().hasGlobalOptions, true)
  api().submit()
  await settle()
  assert.deepEqual(globalIds(settings.store.state.launchOptions), ["b"])
  platform.saveSettings = save
  gate.reject(Error("delete failed"))
  await settle()
  assert.equal(api().state, "reviewing")
  assert.equal(api().hasGlobalOptions, false)
  assert.deepEqual(globalIds(platform.data.launchOptions), ["a"])
  assert.equal(platform.data.launchOptions.length, 1)
})

test("invalid commands are rejected on batch save and ignored in existing settings", () => {
  const bad = { id: "bad", on: 123, off: {}, enableGlobally: true }
  const draft = normalizeSettings()
  const actions = createLaunchOptionActions((recipe) => recipe(draft))
  assert.throws(() => actions.batchCreateLaunchOptions([bad]), /command/i)
  assert.deepEqual(draft.launchOptions, [])
  assert.deepEqual(resolveLaunchOptions([bad]).activeOptions, [])
  const [stored] = normalizeSettings({ launchOptions: [bad] }).launchOptions
  assert.equal(stored.on, "")
  assert.equal(stored.off, "")
})
