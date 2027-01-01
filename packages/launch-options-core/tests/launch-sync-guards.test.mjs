import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate as flush } from "node:timers/promises"
import { classifyCommand } from "launch-options-core/dlo-command"
import { appId, profileKey, setup } from "./core-fixture.mjs"

test("launcher substitutions in assignments cannot become an Original", () => {
  const info = {
    COMMAND: "~/.dlo/run %command%",
    SHORT_SH_COMMAND_PATH: "~/.dlo/run",
    FULL_SH_COMMAND_PATH: "/home/deck/.dlo/run",
  }
  for (const command of [
    'OUT="$(~/.dlo/run %command%)" echo ready',
    "OUT=$(~/.dlo/run %command%) echo ready",
    `bash -c 'OUT="$(~/.dlo/run %command%)" printf ready'`,
  ])
    assert.equal(classifyCommand(command, info), "unknown", command)
  for (const command of [
    'OUT="$(echo ~/.dlo/run)" echo ready',
    `OUT='$(~/.dlo/run %command%)' echo ready`,
  ])
    assert.equal(classifyCommand(command, info), "unmanaged", command)
})

for (const reset of [true, false]) {
  test(`fallback ${reset ? "Reset" : "Revert"} refuses stale commands, scope and identity`, async (t) => {
    const { store, settings, sync, events, preferences } = setup(t)
    preferences.setState((p) => {
      p.autoManageByScope.games = false
    })
    await settings.load()
    if (!reset) {
      settings.actions.setAppOriginalLaunchOptions(profileKey, "--saved")
      await settings.flush()
    }
    events.length = 0
    store.command = "launcher"
    const snapshot = store.snapshot()
    const restore = reset ? sync.resetToEmpty : sync.revertToOriginal
    store.command = "--later"
    await assert.rejects(restore(snapshot), /changed/)
    assert.equal(store.command, "--later")
    store.command = "launcher"
    for (const change of [
      { appId: "another" },
      { profileKey: "another" },
      { autoManageScopeId: "other" },
      { isAuthoritative: false },
    ]) {
      store.subscribeApp = (_, notify) => {
        notify({ ...snapshot, ...change })
        return () => {}
      }
      await assert.rejects(restore(snapshot), /changed/)
    }
    store.subscribeApp = (_, notify) => {
      preferences.setState((p) => {
        p.autoManageByScope.games = true
      })
      notify(snapshot)
      return () => {}
    }
    await assert.rejects(restore(snapshot), /changed/)
    assert.deepEqual(events, [])
    assert.equal(
      settings.actions.getAppOriginalLaunchOptions(profileKey),
      reset ? "" : "--saved",
    )
  })
}

test("a cold automatic request uses the first confirmed load while startup is pending", async (t) => {
  const { settings, sync, platform, events, store } = setup(t)
  const gate = Promise.withResolvers()
  sync.deferApplyUntil(gate.promise)
  store.command = ""
  const applying = sync.autoApplyIfEligible(appId)
  await settings.load()
  settings.actions.setAppOriginalLaunchOptions(profileKey, "--typed")
  await settings.flush()
  gate.resolve()
  assert.equal(await applying, "unconfirmed")
  assert.equal(
    platform.data.profiles[profileKey].originalLaunchOptions,
    "--typed",
  )
  assert.deepEqual(events, ["save"])
})

test("an original edited while startup holds Apply survives queue release", async (t) => {
  const { settings, sync, platform, events } = setup(t)
  await settings.load()
  const gate = Promise.withResolvers()
  sync.deferApplyUntil(gate.promise)
  const applying = sync.autoApplyIfEligible(appId)
  settings.actions.setAppOriginalLaunchOptions(profileKey, "--typed")
  await settings.flush()
  gate.resolve()
  await applying
  assert.equal(
    platform.data.profiles[profileKey].originalLaunchOptions,
    "--typed",
  )
  assert.deepEqual(events, ["save"])
})

for (const ready of [true, false]) {
  test(`automatic Apply preserves a confirmed original edited while checking readiness (${ready})`, async (t) => {
    const { store, settings, sync, platform, events } = setup(t)
    const gate = Promise.withResolvers()
    store.isLauncherReady = () => gate.promise
    const applying = sync.autoApplyIfEligible(appId)
    await flush()
    settings.actions.setAppOriginalLaunchOptions(profileKey, "--typed")
    await settings.flush()
    gate.resolve(ready)
    await applying
    assert.equal(
      platform.data.profiles[profileKey].originalLaunchOptions,
      "--typed",
    )
    assert.deepEqual(events, ["save"])
    assert.equal(store.command, "--custom")
  })
}

test("a missing launcher cannot capture an obsolete command after a readiness delay", async (t) => {
  const { store, settings, sync, platform, events } = setup(t)
  await settings.load()
  settings.actions.setAppOriginalLaunchOptions(profileKey, "--saved")
  await settings.flush()
  const gate = Promise.withResolvers()
  store.isLauncherReady = () => gate.promise
  const applying = sync.autoApplyIfEligible(appId)
  await flush()
  store.command = "--edited"
  gate.resolve(false)
  await applying
  assert.equal(
    platform.data.profiles[profileKey].originalLaunchOptions,
    "--saved",
  )
  assert.deepEqual(events, ["save"])
  assert.equal(store.command, "--edited")
})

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

for (const ready of [true, false]) {
  test(`missing-launcher recovery keeps a successful concurrent edit on revisit (ready=${ready})`, async (t) => {
    const { settings, platform, store, sync, events } = setup(t)
    await settings.load()
    settings.actions.setAppOriginalLaunchOptions(profileKey, "--saved")
    await settings.flush()
    const save = platform.saveSettings.bind(platform)
    const gate = Promise.withResolvers()
    platform.saveSettings = async (data) => {
      await gate.promise
      await save(data)
    }
    store.command = "launcher wrapper"
    store.isLauncherReady = async () => false
    settings.actions.setAppOriginalLaunchOptions(profileKey, "--typed")
    await flush()
    await sync.autoApplyIfEligible(appId)
    assert.equal(store.command, "--saved")
    gate.resolve()
    await settings.flush()
    store.isLauncherReady = async () => ready
    await sync.autoApplyIfEligible(appId)
    assert.equal(
      platform.data.profiles[profileKey].originalLaunchOptions,
      "--typed",
    )
    assert.equal(store.command, ready ? "launcher wrapper" : "--saved")
    assert.equal(events.includes("backup"), false)
    store.command = "--different"
    await sync.autoApplyIfEligible(appId)
    assert.equal(
      platform.data.profiles[profileKey].originalLaunchOptions,
      "--different",
    )
  })
}

test("Apply waits for history dispatch after a pending Delete All", async (t) => {
  const { settings, platform, store, sync, events } = setup(t)
  const gate = Promise.withResolvers()
  platform.deleteAllBackups = () => gate.promise
  const deleting = settings.deleteAllBackups(profileKey)
  const applying = sync.autoApplyIfEligible(appId)
  await flush()
  assert.equal(store.command, "--custom")
  assert.deepEqual(events, [])
  gate.resolve()
  await Promise.all([deleting, applying])
  assert.deepEqual(events, ["backup", "save", "write"])
})

for (const operation of ["Revert", "Reset", "recovery"]) {
  for (const timing of ["load", "setter"]) {
    test(`${operation} rejects an external Original observed at ${timing}`, async (t) => {
      const { settings, platform, store, sync, preferences, events } = setup(t)
      const automatic = operation === "recovery"
      const original = operation === "Reset" ? "" : "--saved"
      platform.data.profiles = {
        [profileKey]: { state: {}, originalLaunchOptions: original },
      }
      await settings.load()
      preferences.setState((p) => {
        p.autoManageByScope.games = automatic
      })
      store.command = "launcher"
      store.isLauncherReady = async () => false
      const gate = Promise.withResolvers()
      const save = platform.saveSettings.bind(platform)
      platform.saveSettings = async (data) => {
        await gate.promise
        await save(data)
      }
      settings.actions.setAppOverrideCommandEnabled(profileKey, true)
      const rejected = assert.rejects(settings.flush(), /changed externally/)
      await flush()
      const replace = () => {
        platform.data.profiles[profileKey].originalLaunchOptions = "--external"
      }
      if (timing === "load") replace()
      let comparisons = 0
      store.writeAppCommandIfCurrent = async (id, _, command, allowed) => {
        comparisons++
        replace()
        await settings.load()
        if (!allowed()) return false
        await store.writeAppCommand(id, command)
        return true
      }
      if (automatic)
        assert.equal(await sync.autoApplyIfEligible(appId), "unconfirmed")
      else {
        const restore =
          operation === "Reset" ? sync.resetToEmpty : sync.revertToOriginal
        await assert.rejects(restore(store.snapshot()), /changed/)
      }
      assert.equal(settings.hasOriginalConflict(profileKey), true)
      assert.equal(comparisons, timing === "load" ? 0 : 1)
      assert.equal(store.command, "launcher")
      assert.deepEqual(events, [])
      gate.resolve()
      await rejected
      assert.equal(
        platform.data.profiles[profileKey].originalLaunchOptions,
        "--external",
      )
    })
  }
}

test("provisional data cannot authorize Apply, Reset or Revert", async (t) => {
  const { settings, store, sync, preferences, events } = setup(t)
  await settings.load()
  settings.isWritePending = () => true
  await sync.autoApplyIfEligible(appId)
  await assert.rejects(sync.applyManagedCommand(store.snapshot()), /pending/)
  store.command = "launcher"
  preferences.setState((p) => {
    p.autoManageByScope.games = false
  })
  await assert.rejects(sync.resetToEmpty(store.snapshot()), /changed/)
  await assert.rejects(
    sync.revertToOriginal(store.snapshot(), "--untrusted"),
    /changed/,
  )
  assert.deepEqual(events, [])
})

for (const key of ["__proto__", "constructor", "toString"]) {
  test(`sync captures, reloads, restores and rolls back an opaque ${key} profile`, async (t) => {
    const { store, platform, settings, sync, preferences } = setup(t)
    store.toProfileKey = () => key
    const snapshot = store.snapshot.bind(store)
    store.snapshot = () => ({ ...snapshot(), profileKey: key })
    store.writeAppCommandIfCurrent = async () => false
    await sync.autoApplyIfEligible(appId)
    assert.equal(Object.hasOwn(platform.data.profiles, key), false)
    store.writeAppCommandIfCurrent = undefined
    await sync.autoApplyIfEligible(appId)
    assert.equal(Object.hasOwn(platform.data.profiles, key), true)
    assert.equal(platform.data.profiles[key].originalLaunchOptions, "--custom")
    assert.equal(store.command, "launcher")
    platform.data = JSON.parse(JSON.stringify(platform.data))
    await settings.load()
    preferences.setState((p) => {
      p.autoManageByScope.games = false
    })
    await sync.revertToOriginal(store.snapshot())
    assert.equal(store.command, "--custom")
    assert.equal(platform.data.profiles[key].originalLaunchOptions, "")
    store.writeAppCommandIfCurrent = async () => false
    await assert.rejects(sync.applyManagedCommand(store.snapshot()), /changed/)
    assert.equal(platform.data.profiles[key].originalLaunchOptions, "")
    assert.equal(
      Object.getPrototypeOf(settings.store.state.profiles),
      Object.prototype,
    )
    assert.equal(
      Object.hasOwn(Object.prototype, "originalLaunchOptions"),
      false,
    )
  })
}
