import assert from "node:assert/strict"
import test from "node:test"
import { profileKey, setup } from "./core-fixture.mjs"
import {
  countActiveLaunchOptions,
  effectiveLaunchOptionCommand,
  isLaunchOptionActive,
  resolveLaunchOptions,
  toHierarchicalLaunchOptions,
} from "launch-options-core/utils"

const ids = (options) => options.map((item) => item.id)

test("active lists preserve catalog order, filter commands and scope whole dropdowns", async (t) => {
  const { platform, settings } = setup(t)
  platform.data.launchOptions = [
    { id: "off", off: "  --off  " },
    { id: "blank", on: " \t", enableGlobally: true },
    { id: "ignored", off: "  " },
    { id: "other", valueId: "mode", group: "Other", on: "--other" },
    { id: "global", enableGlobally: true, on: "--global", off: "--local" },
    {
      id: "default",
      valueId: "mode",
      enableGlobally: true,
      on: "--default",
      off: "--ignored",
    },
    { id: "none", valueId: "fps", fallbackValue: true, on: " " },
    { id: "rate", valueId: "fps", on: "--rate", off: "--ignored" },
  ]
  platform.data.profiles = {
    [profileKey]: {
      state: { other: true, global: false, rate: true },
      originalLaunchOptions: "--separate",
    },
    disabled: { state: { default: false, off: true } },
  }
  await settings.load()
  const { actions, store } = settings
  const { launchOptions, profiles } = store.state
  const active = actions.getAppActiveLaunchOptions(profileKey)
  assert.deepEqual(ids(active), ["off", "other", "global", "rate"])
  assert.deepEqual(ids(actions.getAppActiveGlobalLaunchOptions(profileKey)), [
    "other",
    "global",
  ])
  assert.deepEqual(ids(actions.getAppActiveLocalLaunchOptions(profileKey)), [
    "off",
    "rate",
  ])
  assert.deepEqual(ids(actions.getAppActiveLaunchOptions("fresh")), [
    "off",
    "global",
    "default",
  ])
  assert.deepEqual(ids(actions.getAppActiveLaunchOptions("disabled")), [
    "global",
  ])
  const { checkedIds, activeOptions } = resolveLaunchOptions(
    launchOptions,
    profiles[profileKey],
  )
  assert.deepEqual(activeOptions, active)
  assert.equal(checkedIds.has("off"), false)
  assert.equal(checkedIds.has("blank"), true)
  assert.equal(effectiveLaunchOptionCommand(active[0], false), "--off")
  assert.equal(effectiveLaunchOptionCommand(active[2], false), "--local")
  for (const item of launchOptions) {
    assert.equal(
      isLaunchOptionActive(item, checkedIds.has(item.id)),
      active.includes(item),
    )
  }
  const checked = actions.getAppLaunchOptionState
  assert.equal(
    countActiveLaunchOptions(launchOptions, profileKey, checked),
    active.length,
  )
  const sorted = toHierarchicalLaunchOptions(
    launchOptions,
    false,
    "local-active",
    profileKey,
    checked,
  )
  assert.deepEqual(
    new Set(sorted.slice(0, active.length).map((row) => row.launchOption.id)),
    new Set(ids(active)),
  )
})
