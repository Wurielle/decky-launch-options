import assert from "node:assert/strict"
import { test } from "node:test"
import { produce } from "immer"
import { dataURL, sourceModule } from "./source-module.mjs"
import { setup, profileKey, appId } from "launch-options-core/testing/core"
import { startMachine, settle } from "launch-options-core/testing/machine"
import {
  appLaunchOptionsMachine,
  connect,
} from "launch-options-core/machines/app-launch-options"
import { createProfileActions } from "launch-options-core/settings/profile-actions"
import { getLaunchOptionState } from "launch-options-core/utils/settings"
import { launchOptionFactory, profileFactory } from "launch-options-core/shared"

test("preset Off commands count and sort as active only after explicit selection", async (t) => {
  const { LaunchOptionList } = await import(
    await sourceModule(
      "src/teams/launch-options/components/launch-option-list.tsx",
      {
        "react/jsx-runtime": dataURL(
          "export const jsx=(type,props)=>({type,props}),jsxs=jsx,Fragment='Fragment'",
        ),
        "@decky/ui": dataURL(
          "export const Dropdown='Dropdown',Field='Field',Toggle='Toggle'",
        ),
        "../../../components/launch-option-focus": dataURL(
          "export const LaunchOptionControls='Controls',LaunchOptionControl='Control'",
        ),
        "../../../components/launch-option-action-button": dataURL(
          "export const LaunchOptionActionButton='Actions'",
        ),
      },
    )
  )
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
    const view = api()
    const offHighlighted = (id) => {
      const row = view.localItems.find((item) => item.launchOption.id === id)
      const [field] = LaunchOptionList({ api: view, items: [row] })
      const spans = field.props.description.props.children.props.children
      const off = spans.find((span) => span?.props?.children?.[0] === "OFF: ")
      assert.ok(off)
      return !!off.props.style.color
    }
    assert.equal(offHighlighted("ordinary"), true)
    assert.equal(
      offHighlighted("preset"),
      settings.persisted().profiles[profileKey]?.state.preset === false,
    )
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
  check(true)
  assert.equal(api().pendingConfirmation.type, "resetSelection")
  api().confirm()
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
