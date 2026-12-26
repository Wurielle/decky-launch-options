import assert from "node:assert/strict"
import test from "node:test"
import { createSettingsService } from "../src/core/settings-service.ts"
import { normalizeSettings } from "../src/core/utils/settings.ts"
import {
  appLaunchOptionsMachine,
  connectAppLaunchOptions,
} from "../src/core/machines/index.ts"
import { appId, setup } from "./core-fixture.mjs"
import { settle, startMachine } from "./machine-fixture.mjs"

test("legacy boolean and numeric IDs retain explicit choices through save and reload", async (t) => {
  const { platform, settings } = setup(t)
  platform.data = {
    launchOptions: [
      { id: true, enableGlobally: true, on: "--global" },
      { id: false, on: "--local" },
      { id: 45, on: "--numeric" },
    ],
    profiles: {
      game: { state: { true: false, false: true, 45: true } },
      other: { state: { true: true } },
    },
  }
  const { launchOptions } = await settings.load()
  const [global, local, numeric] = launchOptions.map(({ id }) => id)
  assert.ok(launchOptions.every(({ id }) => typeof id === "string" && id))
  assert.equal(settings.actions.getAppLaunchOptionState("game", global), false)
  settings.actions.setAppOriginalLaunchOptions("other", "--unrelated")
  await settings.flush()
  const reloaded = createSettingsService(platform)
  t.after(() => reloaded.dispose())
  const saved = await reloaded.load()
  assert.deepEqual(saved.launchOptions, launchOptions)
  assert.deepEqual(saved.profiles.game.state, {
    [global]: false,
    [local]: true,
    [numeric]: true,
  })
  assert.deepEqual(saved.profiles.other.state, { [global]: true })
  assert.equal(reloaded.actions.getAppLaunchOptionState("game", global), false)
})

test("an existing string ID owns its profile key before and after a malformed ID", () => {
  for (const ids of [
    [true, "true"],
    ["true", true],
  ]) {
    const { launchOptions, profiles } = normalizeSettings({
      launchOptions: ids.map((id) => ({ id })),
      profiles: { game: { state: { true: false } } },
    })
    assert.equal(launchOptions[ids.indexOf("true")].id, "true")
    assert.notEqual(launchOptions[ids.indexOf(true)].id, "true")
    assert.deepEqual(profiles.game.state, { true: false })
  }
})

test("duplicate malformed IDs cannot silently claim an ambiguous saved choice", () => {
  const launchOptions = [{ id: true }, { id: true }]
  const profiles = { game: { state: { true: false } } }
  assert.throws(
    () => normalizeSettings({ launchOptions, profiles }),
    /Multiple launch options share saved ID/,
  )
  const repaired = normalizeSettings({ launchOptions }).launchOptions
  assert.notEqual(repaired[0].id, repaired[1].id)
})

test("stored non-string groups open as ungrouped options and save safely", async (t) => {
  const context = setup(t)
  const { platform, settings } = context
  platform.data = {
    launchOptions: [{ id: "extra", group: 12, name: "C", on: "--C" }],
  }
  await settings.load()
  const { api } = startMachine(
    t,
    appLaunchOptionsMachine,
    connectAppLaunchOptions,
    {
      ...context,
      appId,
    },
  )
  await settle()
  assert.deepEqual(api().groups, [])
  assert.deepEqual(api().tabCounts, { local: 0, global: 0 })
  settings.actions.setAppOriginalLaunchOptions("other", "--unrelated")
  await settings.flush()
  assert.equal(platform.data.launchOptions[0].group, "")
  assert.equal(platform.data.launchOptions[0].on, "--C")
})

test("invalid nested profiles fail load while sparse profiles remain editable", async (t) => {
  const { settings, platform, events } = setup(t)
  for (const damaged of [
    null,
    [],
    "bad",
    false,
    { state: null },
    { state: [] },
    { state: { option: "false" } },
    { originalLaunchOptions: 12 },
    { overrideCommand: {} },
    { overrideCommandEnabled: "yes" },
    { disableAutoManageLaunchOptions: 1 },
  ]) {
    platform.data = { profiles: { 7: damaged } }
    await assert.rejects(settings.load(), /Invalid settings/)
    assert.equal(settings.persisted(), undefined)
  }
  assert.deepEqual(events, [])
  platform.data = {
    profiles: {
      7: {},
      8: { originalLaunchOptions: "--keep" },
      9: { state: { option: true } },
    },
    launchOptions: [{ id: "option" }],
  }
  await settings.load()
  settings.actions.deleteLaunchOption("option")
  await settings.flush()
  assert.equal(platform.data.profiles[8].originalLaunchOptions, "--keep")
  assert.deepEqual(platform.data.profiles[9].state, {})
})

test(
  "a null profile cannot displace a valid restore during a timed-out save and reload",
  { timeout: 2000 },
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const { platform, settings } = setup(t)
    await settings.load()
    const gate = Promise.withResolvers()
    const save = platform.saveSettings
    platform.saveSettings = async function (data) {
      this.saveSettings = save
      await gate.promise
      await save.call(this, data)
    }
    settings.actions.setAppOriginalLaunchOptions("7", "old")
    const failed = assert.rejects(settings.flush(), /timed out/)
    await settle()
    t.mock.timers.tick(5000)
    await failed
    platform.data = { launchOptions: [{ id: "B" }] }
    await settings.load()
    platform.data = { profiles: { 7: null }, launchOptions: [{ id: "C" }] }
    await assert.rejects(settings.load(), /Invalid settings/)
    settings.dispose()
    const replacement = createSettingsService(platform)
    t.after(() => replacement.dispose())
    await assert.rejects(replacement.load(), /Invalid settings/)
    assert.equal(replacement.readOnly.state, true)
    gate.resolve()
    await replacement.whenWriteSettled()
    assert.equal(platform.data.launchOptions[0].id, "B")
    assert.equal(replacement.readOnly.state, false)
    replacement.actions.deleteLaunchOption("B")
    await replacement.flush()
    assert.deepEqual(platform.data.launchOptions, [])
  },
)
