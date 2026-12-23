import assert from "node:assert/strict"
import { test } from "node:test"
import { produce } from "immer"
import { sourceModule } from "./source-module.mjs"
import { setup, profileKey, appId } from "./core-fixture.mjs"
import { startMachine, settle } from "./machine-fixture.mjs"
import {
  appLaunchOptionsMachine,
  connect,
} from "../src/core/machines/app-launch-options.ts"

const utils = await sourceModule("src/core/utils/settings.ts")
const { createProfileActions } = await import(
  await sourceModule("src/core/settings/profile-actions.ts", {
    "../utils": utils,
  })
)
const { getLaunchOptionState } = await import(utils)
const { launchOptionFactory, profileFactory } =
  await import("../src/core/shared.ts")

test("preset Off commands count and sort as active only after explicit selection", async (t) => {
  const fixture = setup(t)
  const { settings, platform, preferences } = fixture
  platform.data.launchOptions = [
    { id: "ordinary", name: "Z", off: "--ordinary" },
    {
      id: "preset",
      name: "A",
      on: "--on",
      off: "--off",
      requireExplicitSelection: true,
    },
  ]
  platform.data.profiles = { other: { state: { preset: false } } }
  await settings.load()
  preferences.setState((draft) => {
    draft.launchOptionSort = "local-active"
  })
  const { api } = startMachine(t, appLaunchOptionsMachine, connect, {
    ...fixture,
    appId,
  })
  await settle()
  const active = (key) =>
    settings.actions.getAppActiveLocalLaunchOptions(key).map((item) => item.id)
  const check = (selected) => {
    assert.equal(api().tabCounts.local, selected ? 2 : 1)
    assert.deepEqual(
      active(profileKey),
      selected ? ["ordinary", "preset"] : ["ordinary"],
    )
    assert.equal(
      api().localItems[0].launchOption.id,
      selected ? "preset" : "ordinary",
    )
    assert.deepEqual(active("other"), ["ordinary", "preset"])
  }
  check(false)
  for (const value of [true, false]) {
    api().toggleOption("preset", value)
    await settle()
    assert.equal(settings.persisted().profiles[profileKey].state.preset, value)
    check(true)
  }
  api().resetSelection()
  await settle()
  check(false)
})

test("resetting an app restores inherited selections without changing its settings or another app", () => {
  const settings = {
    launchOptions: [
      launchOptionFactory({ id: "local" }),
      launchOptionFactory({ id: "global", enableGlobally: true }),
      launchOptionFactory({
        id: "default",
        valueId: "quality",
        enableGlobally: true,
      }),
      launchOptionFactory({ id: "custom", valueId: "quality" }),
      launchOptionFactory({
        id: "fallback",
        valueId: "renderer",
        fallbackValue: true,
      }),
    ],
    profiles: {
      42: profileFactory({
        state: { local: true, global: false, custom: true, fallback: false },
        originalLaunchOptions: "original %command%",
        overrideCommand: "custom %command%",
        overrideCommandEnabled: true,
        disableAutoManageLaunchOptions: true,
      }),
      43: profileFactory({ state: { local: true, global: false } }),
    },
    environmentVariableMerges: [],
  }
  let saved
  createProfileActions(
    () => settings,
    (update) => {
      saved = produce(settings, update)
    },
  ).resetAppLaunchOptionSelection("42")

  assert.deepEqual(saved.profiles["42"].state, {})
  for (const [id, active] of Object.entries({
    local: false,
    global: true,
    default: true,
    custom: false,
    fallback: true,
  }))
    assert.equal(getLaunchOptionState(saved, "42", id), active, id)
  assert.deepEqual(saved.profiles["42"], {
    ...settings.profiles["42"],
    state: {},
  })
  assert.equal(saved.profiles["43"], settings.profiles["43"])
  assert.equal(saved.launchOptions, settings.launchOptions)
  assert.equal(
    saved.environmentVariableMerges,
    settings.environmentVariableMerges,
  )
  assert.equal(getLaunchOptionState(settings, "42", "local"), true)

  createProfileActions(
    () => saved,
    (update) => {
      saved = produce(saved, update)
    },
  ).resetAppLaunchOptionSelection("unknown")
  assert.equal(saved.profiles.unknown, undefined)
})
