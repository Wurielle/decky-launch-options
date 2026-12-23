import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate as flush } from "node:timers/promises"
import { appId, profileKey, setup } from "./core-fixture.mjs"

test("an opted-out profile or scope still reports the authoritative post-save command", async (t) => {
  const { settings, store, sync, preferences, events } = setup(t)
  await settings.load()
  settings.actions.setAppDisableAutoManageLaunchOptions(profileKey, true)
  await settings.flush()
  const observed = []
  await sync.autoApplyIfEligible(appId, (command) => observed.push(command))
  settings.actions.setAppDisableAutoManageLaunchOptions(profileKey, false)
  await settings.flush()
  preferences.setState((p) => {
    p.autoManageByScope.games = false
  })
  store.command = "launcher"
  await sync.autoApplyIfEligible(appId, (command) => observed.push(command))
  assert.deepEqual(observed, ["--custom", "launcher"])
  assert.equal(store.subscriptions, 0)
  assert.deepEqual(events, ["save", "save"])
})

test("a hung readiness check releases a queued Revert without treating the launcher as missing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { settings, store, sync, preferences, events } = setup(t)
  await settings.load()
  settings.actions.setAppOriginalLaunchOptions(profileKey, "--saved")
  await settings.flush()
  events.length = 0
  store.command = "launcher"
  const gate = Promise.withResolvers()
  store.isLauncherReady = () => gate.promise
  const timedOut = assert.rejects(sync.autoApplyIfEligible(appId), /timed out/)
  await flush()
  preferences.setState((p) => {
    p.autoManageByScope.games = false
  })
  const revert = sync.revertToOriginal(store.snapshot())
  t.mock.timers.tick(5000)
  await timedOut
  assert.equal(await revert, "--saved")
  gate.resolve(false)
  await flush()
  assert.deepEqual(events, ["write", "save"])
  assert.equal(store.command, "--saved")
})

test("unsupported capture never displaces a custom command, even when history is available", async (t) => {
  const { store, sync, events } = setup(t)
  store.capabilities.originalLaunchOptions = false
  for (const backups of [false, true]) {
    store.capabilities.backups = backups
    await sync.autoApplyIfEligible(appId)
    await assert.rejects(sync.applyManagedCommand(store.snapshot()), /preserve/)
    assert.equal(store.command, "--custom")
    assert.deepEqual(events, [])
  }
  store.command = ""
  await sync.autoApplyIfEligible(appId)
  assert.equal(store.command, "launcher")
})

for (const missing of ["originalLaunchOptions", "revert"]) {
  test(`recovery and Revert cannot use an original without ${missing}`, async (t) => {
    const { store, settings, sync, preferences, events } = setup(t)
    await settings.load()
    settings.actions.setAppOriginalLaunchOptions(profileKey, "--private")
    await settings.flush()
    events.length = 0
    store.capabilities[missing] = false
    store.command = "launcher"
    store.isLauncherReady = async () => false
    await sync.autoApplyIfEligible(appId)
    preferences.setState((p) => {
      p.autoManageByScope.games = false
    })
    await assert.rejects(sync.revertToOriginal(store.snapshot()))
    assert.deepEqual(events, [])
    assert.equal(store.command, "launcher")
    assert.equal(
      settings.actions.getAppOriginalLaunchOptions(profileKey),
      "--private",
    )
  })
}
