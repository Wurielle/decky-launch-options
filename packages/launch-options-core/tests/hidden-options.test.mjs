import assert from "node:assert/strict"
import test from "node:test"
import { appId, profileKey, setup } from "./core-fixture.mjs"
import { settle, startMachine } from "./machine-fixture.mjs"
import {
  activeViewId,
  appLaunchOptionsMachine,
  connectAppLaunchOptions,
  hiddenViewId,
} from "launch-options-core/machines"
import { launchOptionFactory } from "launch-options-core/shared"
import {
  getSelectedValueIdLaunchOptionId,
  mergeAccountSettings,
} from "launch-options-core/utils"

const ids = (rows) => rows.map(({ launchOption }) => launchOption.id)
const options = [
  { id: "mode", name: "Video", off: "-off" },
  { id: "low", name: "Video Quality", valueId: "mode", on: "-low" },
  {
    id: "high",
    name: "Detail",
    valueId: "mode",
    group: "__hidden",
    on: "-high",
  },
  { id: "cap", name: "Detail Cap", group: "__hidden", off: "-cap" },
  { id: "fps", name: "Video Quality FPS", on: "-fps" },
  { id: "peer", name: "Video2", off: "-peer" },
]

test("legacy profiles inherit shared visibility only when their catalog omits it", () => {
  const legacy = {
    launchOptions: options,
    profiles: { old: { state: { high: true } } },
  }
  for (const hiddenLaunchOptions of [[], ["option:mode", "value:mode"]]) {
    const shared = {
      launchOptions: options,
      hiddenLaunchOptions,
      profiles: { current: { state: { peer: false } } },
      extra: "kept",
    }
    const merged = mergeAccountSettings(shared, legacy)
    assert.deepEqual(merged.hiddenLaunchOptions, hiddenLaunchOptions)
    assert.deepEqual(merged.profiles, {
      ...legacy.profiles,
      ...shared.profiles,
    })
    assert.equal(merged.extra, "kept")
    for (const conflict of [
      { hiddenLaunchOptions: ["option:peer"] },
      { launchOptions: options.slice(1) },
      { environmentVariableMerges: [] },
      { profiles: { current: { state: { peer: true } } } },
      { extra: "conflict" },
    ]) {
      assert.equal(
        mergeAccountSettings(shared, { ...legacy, ...conflict }),
        undefined,
      )
    }
  }
  assert.equal(
    mergeAccountSettings(legacy, {
      ...legacy,
      hiddenLaunchOptions: ["option:peer"],
    }),
    undefined,
  )
})

async function open(t, useHierarchy, data) {
  const fixture = setup(t)
  const { preferences, platform, settings } = fixture
  platform.data = data ?? {
    launchOptions: options,
    profiles: {
      [profileKey]: { state: { high: true, fps: true } },
      other: { state: { low: true }, originalLaunchOptions: "-other" },
    },
  }
  platform.preferences.load = () => ({ useHierarchy })
  preferences.reload()
  await settings.load()
  const { api } = startMachine(
    t,
    appLaunchOptionsMachine,
    connectAppLaunchOptions,
    {
      ...fixture,
      appId,
    },
  )
  await settle()
  return { ...fixture, api }
}

for (const hierarchy of [true, false]) {
  test(`hide a full tree across dropdown siblings and recover independently (hierarchy ${hierarchy})`, async (t) => {
    const { api, platform, preferences, settings } = await open(t, hierarchy)
    const before = structuredClone(platform.data.profiles)
    assert.notEqual(api().groupTabId("__hidden"), hiddenViewId)
    const parent = api().localItems.find(
      (row) => row.launchOption.id === "mode",
    )
    assert.equal(parent.hasChildren, true)
    api().hideOption(parent.launchOption)
    await settle()
    assert.deepEqual(ids(api().hiddenItems), ["mode"])
    assert.ok(ids(api().localItems).includes("low"))
    assert.equal(
      settings.actions.getAppLaunchOptionState(profileKey, "high"),
      true,
    )
    api().unhideOption(parent.launchOption)
    await settle()
    api().hideOption(parent.launchOption, true)
    await settle()
    assert.deepEqual(ids(api().localItems), ["peer"])
    assert.deepEqual(api().groups, [])
    assert.equal(api().tabCounts[activeViewId], 1)
    assert.equal(api().hiddenItems.length, 4)
    assert.equal(preferences.state.useHierarchy, hierarchy)
    assert.equal(platform.preferences.saved, undefined)
    assert.deepEqual(platform.data.profiles, before)

    const reopened = await open(t, hierarchy, structuredClone(platform.data))
    reopened.api().selectTab(hiddenViewId)
    await settle()
    assert.equal(reopened.api().activeTab, hiddenViewId)
    reopened.api().unhideOption(parent.launchOption)
    await settle()
    assert.deepEqual(ids(reopened.api().localItems).sort(), ["mode", "peer"])
    assert.equal(reopened.api().hiddenItems.length, 3)
    assert.equal(
      reopened.settings.actions.getAppLaunchOptionState("other", "low"),
      false,
    )
  })

  test(`unhide with children crosses a visible dropdown and preserves unrelated rows (hierarchy ${hierarchy})`, async (t) => {
    const { api, platform, preferences } = await open(t, hierarchy)
    const profiles = structuredClone(platform.data.profiles)
    api().hideOption(options[0], true)
    await settle()
    api().hideOption(options[5])
    await settle()
    const hidden = (id) =>
      api().hiddenItems.find((row) => row.launchOption.id === id)
    const dropdown = api().hiddenItems.find((row) => row.launchOption.valueId)
    assert.equal(dropdown.hasHiddenChildren, true)
    assert.equal(hidden("cap").hasHiddenChildren, false)
    api().unhideOption(dropdown.launchOption)
    await settle()
    const root = hidden("mode")
    assert.equal(root.hasHiddenChildren, true)
    api().unhideOption(root.launchOption, true)
    await settle()
    assert.deepEqual(platform.data.hiddenLaunchOptions, ["option:peer"])
    assert.deepEqual(ids(api().hiddenItems), ["peer"])
    assert.deepEqual(platform.data.profiles, profiles)
    assert.equal(preferences.state.useHierarchy, hierarchy)
    assert.equal(platform.preferences.saved, undefined)
    api().hideOption(options[0])
    await settle()
    assert.equal(hidden("mode").hasHiddenChildren, false)
  })
}

test("reimport preserves hidden keys, including newly added values and changing names", async (t) => {
  const { api, settings, platform } = await open(t, true)
  const before = structuredClone(platform.data.profiles)
  const stale = api()
  api().hideOption(options[1])
  await settle()
  assert.ok(ids(api().localItems).includes("mode"))
  assert.ok(ids(api().localItems).includes("fps"))
  stale.selectValueId("mode", "low")
  await settle()
  assert.deepEqual(platform.data.profiles, before)
  api().hideOption(options[0])
  await settle()
  settings.actions.batchCreateLaunchOptions([
    launchOptionFactory({
      id: "mode",
      name: "Renamed",
      enableGlobally: true,
      on: "-new",
    }),
    launchOptionFactory({
      ...options[1],
      name: "Changed",
      fallbackValue: true,
    }),
    launchOptionFactory({
      id: "added",
      name: "Third",
      valueId: "mode",
      enableGlobally: true,
      on: "-third",
    }),
  ])
  await settings.flush()
  assert.deepEqual(platform.data.profiles, before)
  assert.equal(api().hiddenItems.length, 2)
  assert.deepEqual(api().globalItems, [])
  assert.ok(ids(api().hiddenItems).includes("mode"))
  const dropdown = api().hiddenItems.find((item) => item.launchOption.valueId)
  assert.deepEqual(dropdown.choices.map(({ id }) => id).sort(), [
    "added",
    "high",
    "low",
  ])
  for (const app of [profileKey, "other", "fresh"]) {
    assert.equal(settings.actions.getAppLaunchOptionState(app, "mode"), false)
    assert.deepEqual(settings.actions.getAppActiveGlobalLaunchOptions(app), [])
  }
  api().unhideOption(dropdown.launchOption)
  await settle()
  assert.deepEqual(ids(api().hiddenItems), ["mode"])
  assert.equal(
    settings.actions.getAppLaunchOptionState(profileKey, "high"),
    true,
  )
  assert.equal(settings.actions.getAppLaunchOptionState("other", "low"), true)
  assert.equal(settings.actions.getAppLaunchOptionState("fresh", "added"), true)
})

test("moving an Off switch into a hidden dropdown preserves its old implicit choice", async (t) => {
  const { api, settings, platform } = await open(t, true, {
    launchOptions: [
      { id: "x", name: "Switch", off: "-off" },
      { id: "b", name: "Mode", valueId: "d", on: "-original" },
    ],
    profiles: { [profileKey]: { state: { x: false } } },
    hiddenLaunchOptions: ["value:d"],
  })
  settings.actions.batchCreateLaunchOptions([
    launchOptionFactory({
      id: "x",
      name: "Mode",
      valueId: "d",
      on: "-incoming",
    }),
  ])
  await settings.flush()
  assert.deepEqual(platform.data.profiles[profileKey].state, { b: true })
  assert.equal(
    getSelectedValueIdLaunchOptionId(platform.data, profileKey, "d"),
    null,
  )
  assert.deepEqual(settings.actions.getAppActiveLaunchOptions(profileKey), [])
  api().unhideOption(api().hiddenItems[0].launchOption)
  await settle()
  assert.equal(
    getSelectedValueIdLaunchOptionId(platform.data, profileKey, "d"),
    "b",
  )
  assert.deepEqual(platform.data.hiddenLaunchOptions, [])
})

test("a stale hierarchy or external catalog replacement cannot authorize a hide", async (t) => {
  const { api, platform, settings } = await open(t, true)
  const old = api()
  await settings.update((draft) => {
    draft.launchOptions[0].name = "Replacement"
  })
  old.hideOption(options[0], true)
  await settle()
  assert.deepEqual(api().hiddenItems, [])
  platform.data.hiddenLaunchOptions = ["option:peer"]
  api().hideOption(options[0])
  await settle()
  assert.deepEqual(ids(api().hiddenItems), ["peer"])
  assert.deepEqual(platform.data.hiddenLaunchOptions, ["option:peer"])
})
