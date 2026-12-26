import assert from "node:assert/strict"
import test from "node:test"
import { onlineManager } from "@tanstack/query-core"
import { createSettingsService } from "../src/core/settings-service.ts"
import { setup, appId, profileKey } from "./core-fixture.mjs"

test("independent cores use their own settings, preferences and live host lifecycle", async (t) => {
  let active = true
  const first = setup(t, { isActive: () => active })
  const second = setup(t)
  await Promise.all([first.settings.load(), second.settings.load()])
  first.preferences.setState((draft) => {
    draft.autoManageByScope.games = false
  })
  assert.equal(second.preferences.state.autoManageByScope.games, true)
  await first.sync.autoApplyIfEligible(appId)
  assert.equal(first.store.command, "--custom")
  first.preferences.setState((draft) => {
    draft.autoManageByScope.games = true
  })
  active = false
  await first.sync.autoApplyIfEligible(appId)
  await second.sync.autoApplyIfEligible(appId)
  assert.equal(first.store.command, "--custom")
  assert.equal(first.settings.persisted().profiles[profileKey], undefined)
  assert.equal(second.store.command, "launcher")
  assert.equal(
    second.settings.persisted().profiles[profileKey].originalLaunchOptions,
    "--custom",
  )
})

test("offline settings, profile writes and backup reads use local I/O", async (t) => {
  const { settings, platform } = setup(t)
  const previous = onlineManager.isOnline()
  onlineManager.setOnline(false)
  t.after(() => onlineManager.setOnline(previous))
  await settings.load()
  settings.actions.setAppOriginalLaunchOptions(profileKey, "--offline")
  await settings.flush()
  assert.equal(
    platform.data.profiles[profileKey].originalLaunchOptions,
    "--offline",
  )
  assert.deepEqual(
    await settings.queryClient.fetchQuery(settings.backupsQuery(profileKey)),
    [],
  )
})

test("refreshing unchanged legacy settings retains generated merge IDs", async (t) => {
  const { platform, settings } = setup(t)
  platform.data = { envVariableMerges: [{ name: "FLAGS", delimiter: ":" }] }
  const first = await settings.load()
  const next = await settings.load()
  assert.ok(first.environmentVariableMerges[0].id)
  assert.deepEqual(
    next.environmentVariableMerges,
    first.environmentVariableMerges,
  )
})

test("a restore after startup survives reopening and an unrelated save", async (t) => {
  const { platform } = setup(t)
  delete platform.subscribeExternalChanges
  const service = createSettingsService(platform)
  t.after(() => service.dispose())
  platform.data = null
  await service.load()
  platform.data = {
    launchOptions: [{ id: "restored" }],
    profiles: { other: { state: { restored: true } } },
  }
  await service.load()
  assert.equal(service.store.state.launchOptions[0].id, "restored")
  service.actions.setAppOriginalLaunchOptions(profileKey, "--other")
  await service.flush()
  assert.equal(platform.data.profiles.other.state.restored, true)
  assert.equal(platform.data.launchOptions[0].id, "restored")
})

test("an external restore while editing rejects stale queued saves and permits a fresh edit", async (t) => {
  const { platform, events } = setup(t)
  delete platform.subscribeExternalChanges
  const service = createSettingsService(platform)
  t.after(() => service.dispose())
  await service.load()
  platform.data = { launchOptions: [{ id: "restored" }] }
  service.actions.setAppOriginalLaunchOptions(profileKey, "old")
  const first = assert.rejects(service.flush(), /changed externally/)
  service.actions.setAppOriginalLaunchOptions(profileKey, "queued")
  await Promise.all([
    first,
    assert.rejects(service.flush(), /changed externally/),
  ])
  assert.deepEqual(events, [])
  assert.equal(service.store.state.launchOptions[0].id, "restored")
  service.actions.setAppOriginalLaunchOptions(profileKey, "fresh")
  await service.flush()
  assert.equal(platform.data.launchOptions[0].id, "restored")
  assert.equal(
    platform.data.profiles[profileKey].originalLaunchOptions,
    "fresh",
  )
})

test("all action families edit one live settings snapshot and serialize whole-file saves", async (t) => {
  const { platform, settings } = setup(t)
  const { actions } = settings
  await settings.load()
  assert.deepEqual(settings.store.state.environmentVariableMerges, [])
  const save = platform.saveSettings.bind(platform)
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const writes = []
  platform.saveSettings = async (data) => {
    writes.push(data)
    await gate
    await save(data)
  }
  actions.createLaunchOption({ id: "opt", on: "--opt" })
  actions.setAppLaunchOptionState(profileKey, "opt", true)
  actions.createEnvironmentVariableMerge({ name: "PATH", delimiter: ":" })
  assert.equal(actions.getAppLaunchOptionState(profileKey, "opt"), true)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(writes.length, 1)
  assert.deepEqual(settings.persisted().launchOptions, [])
  release()
  await settings.flush()
  assert.equal(writes.length, 3)
  assert.deepEqual(settings.store.state, platform.data)
  assert.equal(platform.data.environmentVariableMerges[0].name, "PATH")
  assert.equal(platform.data.profiles[profileKey].state.opt, true)
})

test("external changes refresh normalized settings without a view or a write-back", async (t) => {
  const { platform, settings, events } = setup(t)
  await settings.load()
  platform.data = { launchOptions: [{ id: "external" }] }
  platform.changed()
  await settings.load()
  assert.equal(settings.store.state.launchOptions[0].priority, 0)
  assert.deepEqual(events, [])
  settings.dispose()
  assert.equal(platform.changed, undefined)
})

test("failed live edits roll back to the confirmed cache and the next edit can save", async (t) => {
  const { platform, settings } = setup(t)
  await settings.load()
  const save = platform.saveSettings
  platform.saveSettings = async () => {
    throw Error("offline")
  }
  settings.actions.setAppOriginalLaunchOptions(profileKey, "--failed")
  await assert.rejects(settings.flush(), /offline/)
  assert.equal(settings.actions.getAppOriginalLaunchOptions(profileKey), "")
  platform.saveSettings = save
  settings.actions.setAppOriginalLaunchOptions(profileKey, "--ok")
  await settings.flush()
  assert.equal(platform.data.profiles[profileKey].originalLaunchOptions, "--ok")
})

test("preferences merge scope defaults with saved choices and persist edits", (t) => {
  const { preferences, platform } = setup(t)
  assert.equal(preferences.state.showCommands, true)
  assert.deepEqual(preferences.state.autoManageByScope, {
    games: true,
    other: false,
  })
  preferences.setState((state) => {
    state.autoManageByScope.games = false
  })
  assert.deepEqual(platform.preferences.saved, preferences.state)
})

test("automatic apply uses opaque keys, backs up before writing, and honors opt-outs", async (t) => {
  const { sync, platform, store, settings, events } = setup(t)
  await sync.autoApplyIfEligible(appId)
  assert.deepEqual(events, ["backup", "save", "write"])
  assert.equal(store.subscriptions, 0)
  assert.equal(
    platform.data.profiles[profileKey].originalLaunchOptions,
    "--custom",
  )
  assert.equal(store.command, "launcher")
  const query = settings.backupsQuery(profileKey)
  const backups = await settings.queryClient.fetchQuery(query)
  assert.equal(backups[0].command, "--custom")
  await settings.deleteBackup(profileKey, backups[0].id)
  assert.equal(
    settings.queryClient.getQueryState(query.queryKey).isInvalidated,
    true,
  )
  assert.deepEqual(await settings.queryClient.fetchQuery(query), [])
  settings.actions.setAppDisableAutoManageLaunchOptions(profileKey, true)
  await settings.flush()
  store.command = "edited"
  await sync.autoApplyIfEligible(appId)
  assert.equal(store.command, "edited")
})

test("manual apply and revert work with auto-management disabled and keep the original on write failure", async (t) => {
  const { sync, preferences, store, settings } = setup(t)
  preferences.setState((state) => {
    state.autoManageByScope.games = false
  })
  await sync.autoApplyIfEligible(appId)
  assert.equal(store.command, "--custom")
  await sync.applyManagedCommand(store.snapshot())
  const write = store.writeAppCommand
  store.writeAppCommand = async () => {
    throw Error("refused")
  }
  await assert.rejects(sync.revertToOriginal(store.snapshot()), /refused/)
  assert.equal(
    settings.actions.getAppOriginalLaunchOptions(profileKey),
    "--custom",
  )
  store.writeAppCommand = write
  await sync.revertToOriginal(store.snapshot())
  assert.equal(store.command, "--custom")
  assert.equal(
    settings.persisted().profiles[profileKey].originalLaunchOptions,
    "",
  )
})

test("reset requires an exact authoritative managed command and an empty original", async (t) => {
  const { sync, preferences, store, events } = setup(t)
  preferences.setState((state) => {
    state.autoManageByScope.games = false
  })
  store.command = "launcher wrapper"
  await assert.rejects(sync.resetToEmpty(store.snapshot()))
  store.command = "launcher"
  await assert.rejects(
    sync.resetToEmpty({ ...store.snapshot(), isAuthoritative: false }),
  )
  assert.deepEqual(events, [])
  await sync.resetToEmpty(store.snapshot())
  assert.equal(store.command, "")
})

test("an unavailable managed command leaves both managed and unmanaged apps untouched", async (t) => {
  const { sync, store, events } = setup(t)
  store.getManagedCommand = async () => null
  const result = await sync.applyManagedCommand(store.snapshot())
  assert.equal(result.launcherReady, false)
  store.command = "launcher wrapper"
  await sync.autoApplyIfEligible(appId)
  assert.equal(store.command, "launcher wrapper")
  assert.deepEqual(events, [])
})

test("a missing launcher restores the saved command only for a managed app", async (t) => {
  const { sync, store, platform, events } = setup(t)
  store.isLauncherReady = async () => false
  await sync.autoApplyIfEligible(appId)
  assert.deepEqual(events, ["backup", "save"])
  assert.equal(
    platform.data.profiles[profileKey].originalLaunchOptions,
    "--custom",
  )
  store.command = "launcher"
  await sync.autoApplyIfEligible(appId)
  assert.equal(store.command, "--custom")
})

test("a rejected edit is removed before queued independent changes are saved", async (t) => {
  const { platform, settings } = setup(t)
  await settings.load()
  const save = platform.saveSettings.bind(platform)
  const writes = []
  platform.saveSettings = async (data) => {
    writes.push(data)
    if (writes.length === 1) throw Error("rejected")
    await save(data)
  }
  settings.actions.setAppOriginalLaunchOptions(profileKey, "rejected command")
  const failed = assert.rejects(settings.flush(), /rejected/)
  settings.actions.setAppOverrideCommand(profileKey, "keep")
  settings.actions.setAppDisableAutoManageLaunchOptions(profileKey, true)
  assert.equal(settings.actions.getAppOverrideCommand(profileKey), "keep")
  await Promise.all([failed, settings.flush()])
  assert.equal(writes.length, 3)
  for (const snapshot of writes.slice(1))
    assert.equal(snapshot.profiles[profileKey].originalLaunchOptions, "")
  assert.equal(platform.data.profiles[profileKey].overrideCommand, "keep")
  assert.equal(
    platform.data.profiles[profileKey].disableAutoManageLaunchOptions,
    true,
  )
  assert.deepEqual(settings.store.state, platform.data)
  assert.match(settings.saveError.state.message, /rejected/)
})

test("dismount retires queued saves even when the previous RPC resolves after a reload", async (t) => {
  const { settings, platform } = setup(t)
  await settings.load()
  const save = platform.saveSettings.bind(platform)
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  platform.saveSettings = async (data) => {
    await save(data)
    started.resolve()
    await finish.promise
  }
  settings.actions.setAppOriginalLaunchOptions(profileKey, "first")
  await started.promise
  settings.actions.setAppOriginalLaunchOptions(profileKey, "queued")
  assert.equal(settings.isWritePending(), false)
  assert.equal(
    settings.inFlightSettings().profiles[profileKey].originalLaunchOptions,
    "first",
  )
  const retired = assert.rejects(settings.flush(), /disposed/)
  settings.dispose()
  platform.saveSettings = save
  const replacement = createSettingsService(platform)
  t.after(() => replacement.dispose())
  const provisional = await replacement.load()
  assert.equal(provisional.profiles[profileKey].originalLaunchOptions, "first")
  assert.equal(replacement.isWritePending(), true)
  assert.equal(replacement.inFlightSettings(), undefined)
  finish.resolve()
  await replacement.whenWriteSettled()
  assert.equal(replacement.isWritePending(), false)
  replacement.actions.setAppOverrideCommand(profileKey, "new owner")
  await replacement.flush()
  await retired
  await assert.rejects(
    settings.update(() => {}),
    /disposed/,
  )
  assert.equal(
    platform.data.profiles[profileKey].originalLaunchOptions,
    "first",
  )
  assert.equal(platform.data.profiles[profileKey].overrideCommand, "new owner")
})

test("Revert cannot report success before an overlapping Apply finishes", async (t) => {
  const { settings, platform, store, sync, preferences, events } = setup(t)
  preferences.setState((s) => {
    s.autoManageByScope.games = false
  })
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const save = platform.saveSettings.bind(platform)
  platform.saveSettings = async (data) => {
    started.resolve()
    await finish.promise
    await save(data)
  }
  store.writeAppCommandIfCurrent = async (id, expected, next, allowed) => {
    if (store.command !== expected || !allowed()) return false
    await store.writeAppCommand(id, next)
    return true
  }
  const snapshot = store.snapshot()
  const applying = sync.applyManagedCommand(snapshot)
  await started.promise
  const reverting = assert.rejects(sync.revertToOriginal(snapshot), /changed/)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(events, ["backup"])
  finish.resolve()
  await Promise.all([applying, reverting])
  assert.equal(store.command, "launcher")
  assert.equal(
    settings.persisted().profiles[profileKey].originalLaunchOptions,
    "--custom",
  )
  await sync.revertToOriginal(store.snapshot())
  assert.equal(store.command, "--custom")
})

test("an older Apply snapshot cannot replace the original of a newer installation", async (t) => {
  const { sync, store, platform } = setup(t)
  const stale = store.snapshot()
  store.command = "--updated"
  const current = sync.applyManagedCommand(store.snapshot())
  const outdated = assert.rejects(sync.applyManagedCommand(stale), /changed/)
  await Promise.all([current, outdated])
  assert.equal(store.command, "launcher")
  assert.equal(
    platform.data.profiles[profileKey].originalLaunchOptions,
    "--updated",
  )
  assert.deepEqual(
    platform.backups.map((b) => b.command),
    ["--updated"],
  )
})

test("a refused Apply restores the previous original while retaining intervening edits", async (t) => {
  const { sync, store, settings, platform } = setup(t)
  await settings.load()
  settings.actions.setAppOriginalLaunchOptions(profileKey, "--before")
  await settings.flush()
  store.writeAppCommandIfCurrent = async () => {
    settings.actions.setAppOverrideCommand(profileKey, "keep me")
    return false
  }
  assert.equal(await sync.autoApplyIfEligible(appId), "unconfirmed")
  assert.equal(
    platform.data.profiles[profileKey].originalLaunchOptions,
    "--before",
  )
  assert.equal(platform.data.profiles[profileKey].overrideCommand, "keep me")
})

test("replaying single and grouped copies preserves IDs and edits targeting those copies", async (t) => {
  const { platform, settings } = setup(t)
  platform.data.launchOptions = [
    { id: "one", name: "One" },
    { id: "low", name: "Preset", valueId: "preset", valueName: "Low" },
    { id: "high", name: "Preset", valueId: "preset", valueName: "High" },
  ]
  await settings.load()
  const save = platform.saveSettings.bind(platform)
  const gate = Promise.withResolvers()
  platform.saveSettings = async (data) => {
    platform.saveSettings = save
    await gate.promise
  }
  const actions = settings.actions
  actions.setAppOriginalLaunchOptions(profileKey, "rejected")
  const failed = assert.rejects(settings.flush(), /rejected/)
  actions.duplicateLaunchOption("one")
  const single = settings.store.state.launchOptions[0]
  actions.updateLaunchOption(single, "name", "Edited copy")
  actions.duplicateLaunchOption("low")
  const [low, high] = settings.store.state.launchOptions
  assert.notEqual(high.valueId, "preset")
  actions.setAppValueIdState(profileKey, high.valueId, high.id)
  gate.reject(Error("rejected"))
  await Promise.all([failed, settings.flush()])
  const copies = platform.data.launchOptions.slice(0, 3)
  assert.deepEqual(
    copies.map((item) => item.id),
    [low.id, high.id, single.id],
  )
  assert.equal(copies[2].name, "Edited copy")
  assert.equal(copies[0].valueId, low.valueId)
  assert.equal(copies[1].valueId, high.valueId)
  assert.equal(platform.data.profiles[profileKey].state[high.id], true)
})

test("startup recovery and Apply share the same per-profile operation queue", async (t) => {
  const { platform, sync, store, settings } = setup(t)
  const started = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const save = platform.saveSettings.bind(platform)
  platform.saveSettings = async (data) => {
    started.resolve()
    await gate.promise
    await save(data)
  }
  const applying = sync.autoApplyIfEligible(appId)
  await started.promise
  const recovery = sync.runForProfile(profileKey, async () => {
    assert.equal(store.command, "launcher")
    assert.equal(
      settings.persisted().profiles[profileKey].originalLaunchOptions,
      "--custom",
    )
  })
  await sync.runForProfile("another", async () => {})
  gate.resolve()
  await Promise.all([applying, recovery])
})

test("missing-launcher recovery uses only a confirmed original and checks it again at write time", async (t) => {
  const { settings, platform, store, sync } = setup(t)
  store.isLauncherReady = async () => false
  store.command = "launcher"
  await settings.load()
  settings.actions.setAppOriginalLaunchOptions(profileKey, "--saved")
  await settings.flush()
  const gate = Promise.withResolvers()
  platform.saveSettings = () => gate.promise
  settings.actions.setAppOriginalLaunchOptions(profileKey, "--unsaved")
  const failed = assert.rejects(settings.flush(), /rejected/)
  await sync.autoApplyIfEligible(appId)
  gate.reject(Error("rejected"))
  await failed
  assert.equal(store.command, "--saved")

  store.command = "launcher"
  store.writeAppCommandIfCurrent = async (_id, _expected, command, allowed) => {
    const updated = structuredClone(settings.persisted())
    updated.profiles[profileKey].originalLaunchOptions = "--newer"
    settings.queryClient.setQueryData(settings.settingsQuery.queryKey, updated)
    if (!allowed()) return false
    store.command = command
    return true
  }
  assert.equal(await sync.autoApplyIfEligible(appId), "unconfirmed")
  assert.equal(store.command, "launcher")
})

test("Revert can use authoritative Steam details without launcher metadata, while Reset still requires classification", async (t) => {
  const { settings, preferences, store, sync } = setup(t)
  preferences.setState((p) => {
    p.autoManageByScope.games = false
  })
  store.command = "launcher"
  await settings.load()
  const unknown = { ...store.snapshot(), status: "unknown" }
  await assert.rejects(sync.resetToEmpty(unknown))
  settings.actions.setAppOriginalLaunchOptions(profileKey, "--saved")
  await settings.flush()
  await assert.rejects(
    sync.revertToOriginal({ ...unknown, isAuthoritative: false }),
  )
  assert.equal(await sync.revertToOriginal(unknown), "--saved")
  assert.equal(store.command, "--saved")
  assert.equal(
    settings.persisted().profiles[profileKey].originalLaunchOptions,
    "",
  )
})

const settle = () => new Promise((resolve) => setImmediate(resolve))

function withoutWatcher(t) {
  const { platform, events } = setup(t)
  delete platform.subscribeExternalChanges
  const settings = createSettingsService(platform)
  t.after(() => settings.dispose())
  return { settings, platform, events }
}

function pauseNextRead(platform) {
  const gate = Promise.withResolvers()
  const load = platform.loadSettings
  platform.loadSettings = () => {
    platform.loadSettings = load
    return gate.promise
  }
  return gate
}

for (const source of [
  "refresh",
  "watcher",
  "shared cache",
  "cache only",
  "unchanged",
]) {
  test(`a failed preflight replays queued edits only in the original library (${source})`, async (t) => {
    const { settings, platform, events } =
      source === "watcher" ? setup(t) : withoutWatcher(t)
    platform.data = { launchOptions: [{ id: "original" }] }
    const raw = structuredClone(platform.data)
    const original = await settings.load()
    const gate = pauseNextRead(platform)
    const refresh = settings.load()
    const preflight = pauseNextRead(platform)
    settings.actions.setAppOriginalLaunchOptions("7", "s")
    const failed = assert.rejects(settings.flush(), /preflight failed/)
    settings.actions.setAppOriginalLaunchOptions("7", "st")
    const unchanged = source === "unchanged" || source === "cache only"
    const queued = unchanged
      ? settings.flush()
      : assert.rejects(settings.flush(), /changed externally/)
    await settle()

    if (!unchanged) {
      platform.data = {
        launchOptions: [{ id: "restored" }],
        profiles: {
          7: { state: { restored: true }, originalLaunchOptions: "RESTORED" },
        },
      }
    }
    if (source === "watcher") platform.changed()
    gate.resolve(structuredClone(source === "refresh" ? platform.data : raw))
    await refresh
    if (source === "shared cache" || source === "cache only") {
      settings.queryClient.setQueryData(["settings"], {
        ...original,
        ...platform.data,
        launchOptions: [{ ...original.launchOptions[0], id: "restored" }],
      })
    }
    preflight.reject(Error("preflight failed"))
    await Promise.all([failed, queued])
    await settle()
    assert.deepEqual(events, unchanged ? ["save"] : [])
    assert.equal(
      platform.data.profiles[7].originalLaunchOptions,
      unchanged ? "st" : "RESTORED",
    )
    assert.equal(
      settings.store.state.launchOptions[0].id,
      unchanged ? "original" : "restored",
    )
    assert.deepEqual(settings.persisted(), settings.store.state)
    settings.actions.setAppOverrideCommand("7", "fresh")
    await settings.flush()
    assert.equal(platform.data.profiles[7].overrideCommand, "fresh")
  })
}

test("a stale preflight result cannot override a newer observed refresh", async (t) => {
  const { settings, platform, events } = withoutWatcher(t)
  const old = structuredClone(platform.data)
  await settings.load()
  const read = pauseNextRead(platform)
  const refresh = settings.load()
  const preflight = pauseNextRead(platform)
  settings.actions.setAppOriginalLaunchOptions("7", "old")
  const failed = assert.rejects(settings.flush(), /changed externally/)
  await settle()
  platform.data = { launchOptions: [{ id: "restored" }] }
  read.resolve(structuredClone(platform.data))
  await refresh
  preflight.resolve(old)
  await failed
  assert.deepEqual(events, [])
  assert.equal(settings.store.state.launchOptions[0].id, "restored")
})

for (const source of ["watcher", "refresh"]) {
  for (const when of ["before", "after"]) {
    test(`a restore observed ${when} timeout survives a late settings write (${source})`, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] })
      const { settings, platform } =
        source === "watcher" ? setup(t) : withoutWatcher(t)
      await settings.load()
      const gate = Promise.withResolvers()
      const save = platform.saveSettings
      platform.saveSettings = async (data) => {
        platform.saveSettings = save
        await gate.promise
        await save.call(platform, data)
        platform.changed?.()
      }
      settings.actions.setAppOriginalLaunchOptions("7", "stale")
      const first = assert.rejects(
        settings.flush(),
        /timed out|changed externally/,
      )
      await settle()
      const restore = () => {
        platform.data = { launchOptions: [{ id: "restored" }] }
        platform.changed?.()
      }
      if (when === "before") restore()
      t.mock.timers.tick(5000)
      await first
      if (when === "after") {
        restore()
        if (source === "refresh") await settings.load()
      }
      await settle()
      gate.resolve()
      await settle()
      assert.equal(platform.data.launchOptions[0].id, "restored")
      assert.deepEqual(settings.store.state, platform.data)
      settings.actions.setAppOverrideCommand("7", "fresh")
      await settings.flush()
      assert.equal(platform.data.profiles[7].overrideCommand, "fresh")
    })
  }
}

test("a same-turn edit cannot overwrite a refresh resolving to another library", async (t) => {
  const { settings, platform, events } = withoutWatcher(t)
  platform.data = { launchOptions: [{ id: "original" }] }
  await settings.load()
  platform.data = {
    launchOptions: [{ id: "restored" }],
    profiles: { 9: { state: { restored: true } } },
  }
  const gate = pauseNextRead(platform)
  const refresh = settings.load()
  gate.resolve(structuredClone(platform.data))
  await Promise.resolve()
  settings.actions.setAppLaunchOptionState("1", "original", true)
  const failed = assert.rejects(settings.flush(), /changed externally/)
  assert.equal((await refresh).launchOptions[0].id, "restored")
  await failed
  assert.deepEqual(events, [])
  assert.equal(settings.store.state.launchOptions[0].id, "restored")
  settings.actions.setAppLaunchOptionState("1", "restored", true)
  await settings.flush()
  assert.equal(platform.data.profiles["9"].state.restored, true)
  assert.equal(platform.data.profiles["1"].state.restored, true)
})

test("a malformed restore cannot pass refresh retries or authorize preflight", async (t) => {
  const { settings, platform, events } = withoutWatcher(t)
  platform.data = { launchOptions: [{ id: "old" }] }
  await settings.load()
  platform.data = {
    launchOptions: [{ id: "restored" }],
    environmentVariableMerges: {},
  }
  for (let i = 0; i < 2; i++) {
    await assert.rejects(settings.load())
    settings.actions.setAppOverrideCommand(profileKey, "edit")
    await assert.rejects(settings.flush())
  }
  assert.deepEqual(events, [])
  platform.data.environmentVariableMerges = []
  assert.equal((await settings.load()).launchOptions[0].id, "restored")
})

test("the shared query cache cannot substitute a different library for an unchanged file", async (t) => {
  const { settings, platform, events } = withoutWatcher(t)
  platform.data = { envVariableMerges: [{ name: "OLD", delimiter: ":" }] }
  const loaded = await settings.load()
  const inject = () =>
    settings.queryClient.setQueryData(["settings"], {
      ...loaded,
      launchOptions: [{ id: "injected" }],
    })
  inject()
  assert.deepEqual(await settings.load(), loaded)
  inject()
  settings.actions.setAppOriginalLaunchOptions("1", "stale")
  await assert.rejects(settings.flush(), /changed externally/)
  assert.deepEqual(settings.store.state, loaded)
  assert.deepEqual(events, [])
})

test("a watcher event during the initial read forces a second read before use", async (t) => {
  const { settings, platform, events } = setup(t)
  const gate = pauseNextRead(platform)
  const first = settings.load()
  platform.data = { launchOptions: [{ id: "new" }] }
  platform.changed()
  gate.resolve({ launchOptions: [{ id: "old" }] })
  assert.equal((await first).launchOptions[0].id, "new")
  assert.equal(settings.store.state.launchOptions[0].id, "new")
  assert.deepEqual(events, [])
})

test("a restore observed during a write survives it and invalidates queued edits", async (t) => {
  const { settings, platform } = setup(t)
  await settings.load()
  const gate = Promise.withResolvers()
  const save = platform.saveSettings.bind(platform)
  platform.saveSettings = async (data) => {
    await gate.promise
    await save(data)
    platform.changed()
  }
  settings.actions.setAppOriginalLaunchOptions("1", "old")
  const old = assert.rejects(settings.flush(), /changed externally/)
  await settle()
  platform.data = { launchOptions: [{ id: "restored" }] }
  platform.changed()
  settings.actions.setAppOverrideCommand("1", "queued")
  const queued = assert.rejects(settings.flush(), /changed externally/)
  gate.resolve()
  await Promise.all([old, queued])
  assert.equal(platform.data.launchOptions[0].id, "restored")
  assert.deepEqual(platform.data.profiles, {})
  assert.deepEqual(settings.store.state, platform.data)
  settings.actions.setAppOverrideCommand("1", "fresh")
  await settings.flush()
  assert.equal(platform.data.profiles["1"].overrideCommand, "fresh")
})

test("late initial and preflight reads cannot publish or write after timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { settings, platform, events } = withoutWatcher(t)
  const initial = pauseNextRead(platform)
  const timedOut = assert.rejects(settings.load(), /timed out/)
  t.mock.timers.tick(5000)
  await timedOut
  platform.data = { launchOptions: [{ id: "new" }] }
  await settings.load()
  const preflight = pauseNextRead(platform)
  settings.actions.setAppOriginalLaunchOptions("1", "stale")
  const rejected = assert.rejects(settings.flush(), /timed out/)
  await settle()
  t.mock.timers.tick(5000)
  await rejected
  settings.actions.setAppOriginalLaunchOptions("1", "fresh")
  await settings.flush()
  initial.resolve(null)
  preflight.resolve(null)
  await settle()
  assert.deepEqual(events, ["save"])
  assert.deepEqual(settings.store.state, platform.data)
  assert.equal(platform.data.profiles["1"].originalLaunchOptions, "fresh")
  assert.equal(platform.data.launchOptions[0].id, "new")
})

test("post-replace errors preserve confirmed settings and independent queued edits", async (t) => {
  const { settings, platform } = withoutWatcher(t)
  await settings.load()
  const save = platform.saveSettings
  platform.saveSettings = async (data) => {
    await save.call(platform, data)
    platform.saveSettings = save
    throw Error("fsync failed")
  }
  settings.actions.setAppOriginalLaunchOptions("1", "--landed")
  const failed = assert.rejects(settings.flush(), (error) => {
    assert.match(error.message, /fsync failed/)
    assert.equal(
      settings.committedSettings(error).profiles["1"].originalLaunchOptions,
      "--landed",
    )
    return true
  })
  settings.actions.setAppOverrideCommand("1", "later")
  await Promise.all([failed, settings.flush()])
  assert.equal(platform.data.profiles["1"].originalLaunchOptions, "--landed")
  assert.equal(platform.data.profiles["1"].overrideCommand, "later")
  assert.deepEqual(settings.store.state, platform.data)
})

test("a timed-out write cannot race another save and a late reply reconciles the file", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { settings, platform, events } = withoutWatcher(t)
  await settings.load()
  const gate = Promise.withResolvers()
  const save = platform.saveSettings.bind(platform)
  platform.saveSettings = async (data) => {
    await gate.promise
    await save(data)
  }
  settings.actions.setAppOriginalLaunchOptions("1", "late")
  const timedOut = assert.rejects(settings.flush(), /timed out/)
  await settle()
  t.mock.timers.tick(5000)
  await timedOut
  settings.actions.setAppOverrideCommand("1", "must not race")
  await assert.rejects(settings.flush(), /still pending/)
  assert.deepEqual(events, [])
  gate.resolve()
  await settle()
  assert.equal(settings.persisted().profiles["1"].originalLaunchOptions, "late")
  settings.actions.setAppOverrideCommand("1", "fresh")
  await settings.flush()
  assert.deepEqual(events, ["save", "save"])
  assert.equal(platform.data.profiles["1"].originalLaunchOptions, "late")
  assert.equal(platform.data.profiles["1"].overrideCommand, "fresh")
})

test("a later external restore wins over both the local write and the first watcher event", async (t) => {
  const { settings, platform, events } = setup(t)
  await settings.load()
  const gate = Promise.withResolvers()
  const save = platform.saveSettings.bind(platform)
  platform.saveSettings = async (data) => {
    await gate.promise
    await save(data)
    platform.data = { launchOptions: [{ id: "latest" }] }
    platform.changed()
  }
  settings.actions.setAppOriginalLaunchOptions("1", "old")
  const failed = assert.rejects(settings.flush(), /changed externally/)
  await settle()
  platform.data = { launchOptions: [{ id: "first" }] }
  platform.changed()
  gate.resolve()
  await failed
  assert.deepEqual(events, ["save"])
  assert.equal(platform.data.launchOptions[0].id, "latest")
  assert.equal(settings.store.state.launchOptions[0].id, "latest")
})

test("an outstanding refresh must finish before the host can replace its file", async (t) => {
  const { settings, platform, events } = withoutWatcher(t)
  await settings.load()
  const gate = pauseNextRead(platform)
  const refreshing = settings.load()
  settings.actions.setAppOriginalLaunchOptions("7", "old")
  const failed = assert.rejects(settings.flush(), /changed externally/)
  await settle()
  assert.deepEqual(events, [])
  platform.data = { launchOptions: [{ id: "B" }] }
  gate.resolve(structuredClone(platform.data))
  await Promise.all([refreshing, failed])
  assert.deepEqual(events, [])
  assert.equal(settings.persisted().launchOptions[0].id, "B")
  settings.actions.setAppOverrideCommand("7", "fresh")
  await settings.flush()
  assert.equal(platform.data.launchOptions[0].id, "B")
  assert.equal(platform.data.profiles[7].overrideCommand, "fresh")
})

function holdSave(platform) {
  const gate = Promise.withResolvers()
  const save = platform.saveSettings
  platform.saveSettings = async (data) => {
    platform.saveSettings = save
    await gate.promise
    await save.call(platform, data)
  }
  return gate
}

async function timeoutSave(t, settings, platform) {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const gate = holdSave(platform)
  settings.actions.setAppOriginalLaunchOptions("7", "old")
  const failed = settings.flush().catch((error) => error)
  await settle()
  t.mock.timers.tick(5000)
  const error = await failed
  assert.match(error.message, /timed out/)
  const late = settings.lateCommit(error)
  assert.ok(late)
  assert.equal(settings.lateCommit(new Error(error.message)), undefined)
  return { gate, late }
}

for (const outcome of ["success", "failure"]) {
  test(
    `an unresolved old write allows provisional reads but no mutations until late ${outcome}`,
    { timeout: 2000 },
    async (t) => {
      const { platform, events } = withoutWatcher(t)
      const fence = {}
      platform.data = { envVariableMerges: [{ name: "FLAGS", delimiter: ":" }] }
      const old = createSettingsService(platform, undefined, { fence })
      await old.load()
      const { gate, late } = await timeoutSave(t, old, platform)
      assert.equal(old.isWritePending(), true)
      await assert.rejects(
        old.update(() => {}),
        /read-only/,
      )
      old.dispose()
      // The old dialog must be released even if the host never replies.
      assert.equal(await late, undefined)
      const replacement = createSettingsService(
        {
          loadSettings: () => platform.loadSettings(),
          saveSettings: (data) => platform.saveSettings(data),
          saveBackup: () => assert.fail("provisional history write"),
          deleteBackup: () => assert.fail("provisional delete"),
          deleteAllBackups: () => assert.fail("provisional clear"),
        },
        undefined,
        { fence },
      )
      t.after(() => replacement.dispose())
      let settled = false
      const ready = replacement.whenWriteSettled().then(() => {
        settled = true
      })
      for (let i = 0; i < 5; i++) {
        const current = await replacement.load()
        assert.equal(current.environmentVariableMerges[0].name, "FLAGS")
        assert.equal(replacement.store.state, current)
        assert.equal(replacement.readOnly.state, true)
        assert.equal(settled, false)
        t.mock.timers.tick(5001)
      }
      const provisional = replacement.store.state
      await assert.rejects(
        replacement.update(() => assert.fail("recipe ran")),
        /read-only/,
      )
      await assert.rejects(replacement.saveBackup("7", "blocked"), /read-only/)
      await assert.rejects(replacement.deleteBackup("7", "1"), /read-only/)
      await assert.rejects(replacement.deleteAllBackups("7"), /read-only/)
      assert.equal(replacement.store.state, provisional)
      assert.equal(platform.data.environmentVariableMerges, undefined)
      assert.deepEqual(events, [])
      if (outcome === "failure") gate.reject(Error("refused"))
      else gate.resolve()
      await ready
      assert.equal(replacement.isWritePending(), false)
      assert.equal(
        replacement.store.state.profiles[7]?.originalLaunchOptions,
        outcome === "failure" ? undefined : "old",
      )
      replacement.actions.setAppOverrideCommand("7", "fresh")
      await replacement.flush()
      assert.equal(platform.data.profiles[7].overrideCommand, "fresh")
    },
  )
}

for (const outcome of [
  "reload",
  "transient",
  "newer",
  "rejection",
  "repair timeout",
]) {
  test(
    `observed replacements survive interrupted verification (${outcome})`,
    { timeout: 2000 },
    async (t) => {
      const { platform, settings, events } = withoutWatcher(t)
      platform.data = { launchOptions: [{ id: "A" }] }
      await settings.load()
      const { gate, late } = await timeoutSave(t, settings, platform)
      platform.data = { launchOptions: [{ id: "B" }] }
      assert.equal((await settings.load()).launchOptions[0].id, "B")
      let owner = settings
      if (outcome !== "transient") {
        settings.dispose()
        owner = createSettingsService(platform)
        t.after(() => owner.dispose())
        assert.equal(owner.isWritePending(), true)
      }
      const ready = owner.whenWriteSettled()
      const read = platform.loadSettings
      let checks = 0
      platform.loadSettings = async () => {
        if (++checks === 1) {
          if (outcome === "transient") throw Error("temporary")
          if (outcome === "newer")
            platform.data = { launchOptions: [{ id: "C" }] }
        }
        return read.call(platform)
      }
      const repair =
        outcome === "repair timeout" ? holdSave(platform) : undefined
      if (outcome === "rejection") gate.reject(Error("offline"))
      else gate.resolve()
      if (repair) {
        await settle()
        t.mock.timers.tick(5000)
        await settle()
        assert.equal(owner.isWritePending(), true)
        await assert.rejects(
          owner.update(() => {}),
          /read-only/,
        )
        repair.resolve()
      }
      await ready
      assert.equal(await late, undefined)
      const expected = outcome === "newer" ? "C" : "B"
      assert.equal(platform.data.launchOptions[0].id, expected)
      assert.equal(owner.store.state.launchOptions[0].id, expected)
      assert.equal(
        events.length,
        outcome === "rejection" ? 0 : outcome === "newer" ? 1 : 2,
      )
      assert.equal(owner.isWritePending(), false)
    },
  )
}

test(
  "repeated verification failures keep the observed restore for a later refresh",
  { timeout: 2000 },
  async (t) => {
    const { platform, settings, events } = withoutWatcher(t)
    await settings.load()
    const { gate, late } = await timeoutSave(t, settings, platform)
    platform.data = { launchOptions: [{ id: "restored" }] }
    await settings.load()
    const read = platform.loadSettings
    platform.loadSettings = async () => {
      throw Error("host restarting")
    }
    let completed = false
    void late.then(() => {
      completed = true
    })
    gate.resolve()
    await settle()
    assert.equal(completed, false, "verification is still inconclusive")
    assert.equal(settings.isWritePending(), true)
    assert.match(settings.saveError.state.message, /restarting/)
    await assert.rejects(
      settings.update(() => {}),
      /read-only/,
    )
    const ready = settings.whenWriteSettled()
    platform.loadSettings = read
    await settings.load()
    await ready
    assert.equal(await late, undefined, "the restored library won")
    assert.equal(settings.isWritePending(), false)
    assert.equal(platform.data.launchOptions[0].id, "restored")
    assert.equal(settings.store.state.launchOptions[0].id, "restored")
    assert.deepEqual(events, ["save", "save"])
  },
)

test(
  "watcher observations survive repeated dismounts and a newer restore wins",
  { timeout: 2000 },
  async (t) => {
    const { platform, settings, events } = setup(t)
    await settings.load()
    const { gate, late } = await timeoutSave(t, settings, platform)
    platform.data = { launchOptions: [{ id: "first" }] }
    platform.changed()
    await settle()
    settings.dispose()
    const second = createSettingsService(platform)
    await second.load()
    platform.data = { launchOptions: [{ id: "second" }] }
    platform.changed()
    await settle()
    second.dispose()
    const third = createSettingsService(platform)
    t.after(() => third.dispose())
    gate.resolve()
    await third.whenWriteSettled()
    assert.equal(await late, undefined)
    assert.equal(platform.data.launchOptions[0].id, "second")
    assert.equal(third.store.state.launchOptions[0].id, "second")
    assert.deepEqual(events, ["save", "save"])
  },
)

for (const outcome of ["success", "failure", "disposed"]) {
  test(`lateCommit identifies only the timed-out save (${outcome})`, async (t) => {
    const { settings, platform } = withoutWatcher(t)
    await settings.load()
    const { gate, late } = await timeoutSave(t, settings, platform)
    settings.actions.setAppOverrideCommand("7", "blocked")
    await assert.rejects(settings.flush(), (error) => {
      assert.equal(settings.lateCommit(error), undefined)
      return /still pending/.test(error.message)
    })
    if (outcome === "disposed") settings.dispose()
    if (outcome === "failure") gate.reject(Error("host failed"))
    else gate.resolve()
    const saved = await late
    if (outcome === "success") {
      assert.deepEqual(saved, platform.data)
      assert.equal(saved.profiles[7].originalLaunchOptions, "old")
      assert.equal(saved.profiles[7].overrideCommand, undefined)
    } else assert.equal(saved, undefined)
    if (outcome !== "disposed") {
      settings.actions.setAppOverrideCommand("7", "fresh")
      await settings.flush()
      assert.equal(platform.data.profiles[7].overrideCommand, "fresh")
    }
  })
}

test("a newer accepted load supersedes the stale read checking a late repair", async (t) => {
  const { settings, platform, events } = withoutWatcher(t)
  await settings.load()
  const { gate, late } = await timeoutSave(t, settings, platform)
  platform.data = { launchOptions: [{ id: "B" }] }
  await settings.load()
  const check = pauseNextRead(platform)
  gate.resolve()
  await settle()
  const displaced = structuredClone(platform.data)
  assert.equal(displaced.profiles[7].originalLaunchOptions, "old")
  platform.data = { launchOptions: [{ id: "C" }] }
  assert.equal((await settings.load()).launchOptions[0].id, "C")
  check.resolve(displaced)
  assert.equal(await late, undefined)
  assert.deepEqual(events, ["save"])
  assert.equal(platform.data.launchOptions[0].id, "C")
  assert.equal(settings.store.state.launchOptions[0].id, "C")
  settings.actions.setAppOverrideCommand("7", "fresh")
  await settings.flush()
  assert.equal(platform.data.launchOptions[0].id, "C")
})

test("returning to the original library supersedes an earlier restore", async (t) => {
  const { settings, platform } = withoutWatcher(t)
  platform.data = { launchOptions: [{ id: "A" }] }
  await settings.load()
  const { gate, late } = await timeoutSave(t, settings, platform)
  for (const id of ["B", "A"]) {
    platform.data = { launchOptions: [{ id }] }
    await settings.load()
  }
  gate.resolve()
  assert.equal(await late, undefined)
  assert.equal(platform.data.launchOptions[0].id, "A")
  assert.deepEqual(platform.data.profiles, {})
  assert.deepEqual(settings.store.state, platform.data)
})

test("a watcher remains active while repairing a displaced restore", async (t) => {
  const { settings, platform, events } = setup(t)
  await settings.load()
  const first = holdSave(platform)
  settings.actions.setAppOriginalLaunchOptions("7", "old")
  const failed = assert.rejects(settings.flush(), /changed externally/)
  await settle()
  platform.data = { launchOptions: [{ id: "B" }] }
  platform.changed()
  const repair = holdSave(platform)
  first.resolve()
  await settle()
  assert.deepEqual(events, ["save"])
  platform.data = { launchOptions: [{ id: "C" }] }
  platform.changed()
  repair.resolve()
  await failed
  await settle()
  assert.deepEqual(events, ["save", "save", "save"])
  assert.equal(platform.data.launchOptions[0].id, "C")
  assert.deepEqual(settings.store.state, platform.data)
  settings.actions.setAppOverrideCommand("7", "fresh")
  await settings.flush()
  assert.equal(platform.data.launchOptions[0].id, "C")
})

for (const observed of [false, true]) {
  test(
    `an invalid provisional read cannot poison recovery across reload (prior restore=${observed})`,
    { timeout: 2000 },
    async (t) => {
      const { platform, settings } = withoutWatcher(t)
      platform.data = { launchOptions: [{ id: "A" }] }
      await settings.load()
      const { gate } = await timeoutSave(t, settings, platform)
      if (observed) {
        platform.data = { launchOptions: [{ id: "B" }] }
        await settings.load()
      }
      platform.data = { launchOptions: "invalid" }
      await assert.rejects(settings.load(), /Invalid settings/)
      settings.dispose()
      const replacement = createSettingsService(platform)
      t.after(() => replacement.dispose())
      await assert.rejects(replacement.load(), /Invalid settings/)
      assert.equal(replacement.readOnly.state, true)
      gate.resolve()
      await replacement.whenWriteSettled()
      assert.equal(replacement.readOnly.state, false)
      assert.equal(platform.data.launchOptions[0].id, observed ? "B" : "A")
      assert.deepEqual(replacement.store.state, platform.data)
      replacement.actions.setAppOverrideCommand("7", "fresh")
      await replacement.flush()
      assert.equal(platform.data.profiles[7].overrideCommand, "fresh")
    },
  )
}

for (const outcome of ["rejected", "timeout", "committed", "newer", "reload"]) {
  test(
    `a failed repair retains its target until verified (${outcome})`,
    { timeout: 2000 },
    async (t) => {
      const { platform, settings, events } = withoutWatcher(t)
      platform.data = { launchOptions: [{ id: "A" }] }
      await settings.load()
      const { gate, late } = await timeoutSave(t, settings, platform)
      platform.data = { launchOptions: [{ id: "B" }] }
      await settings.load()
      const repair = Promise.withResolvers()
      const save = platform.saveSettings
      let attempts = 0
      platform.saveSettings = async (value) => {
        attempts++
        if (attempts === 1) {
          assert.equal(value.launchOptions[0].id, "B")
          if (outcome === "committed") await save.call(platform, value)
          await repair.promise
        } else if (outcome === "reload" && attempts === 2) {
          throw Error("repair still unavailable")
        } else await save.call(platform, value)
      }
      gate.resolve()
      await settle()
      assert.equal(attempts, 1)
      if (outcome === "timeout") {
        t.mock.timers.tick(5000)
        await settle()
        assert.equal(settings.readOnly.state, true)
        assert.equal(attempts, 1)
      }
      if (outcome === "newer") {
        platform.data = { launchOptions: [{ id: "C" }] }
        await settings.load()
      }
      repair.reject(Error("repair refused"))
      await settle()
      let owner = settings
      if (outcome === "reload") {
        assert.equal(settings.readOnly.state, true)
        assert.equal(attempts, 2)
        settings.dispose()
        owner = createSettingsService(platform)
        t.after(() => owner.dispose())
      } else if (settings.readOnly.state) {
        await assert.rejects(
          settings.update(() => {}),
          /read-only/,
        )
        await settings.load()
      }
      await owner.whenWriteSettled()
      assert.equal(await late, undefined)
      assert.equal(owner.readOnly.state, false)
      assert.equal(
        platform.data.launchOptions[0].id,
        outcome === "newer" ? "C" : "B",
      )
      assert.deepEqual(owner.store.state, owner.persisted())
      assert.equal(
        owner.store.state.launchOptions[0].id,
        platform.data.launchOptions[0].id,
      )
      assert.equal(events.length, outcome === "newer" ? 1 : 2)
      const retries = {
        newer: 0,
        committed: 0,
        timeout: 1,
        rejected: 1,
        reload: 2,
      }
      assert.equal(attempts, 1 + retries[outcome])
    },
  )
}

test(
  "repeatedly refused repairs remain bounded and cannot unlock the overwritten file",
  { timeout: 2000 },
  async (t) => {
    const { platform, settings } = withoutWatcher(t)
    await settings.load()
    const { gate, late } = await timeoutSave(t, settings, platform)
    platform.data = { launchOptions: [{ id: "B" }] }
    await settings.load()
    const save = platform.saveSettings
    let attempts = 0
    platform.saveSettings = async () => {
      attempts++
      throw Error("refused")
    }
    gate.resolve()
    await settle()
    await settings.load()
    await settle()
    assert.equal(attempts, 4)
    assert.equal(settings.readOnly.state, true)
    await assert.rejects(
      settings.update(() => {}),
      /read-only/,
    )
    platform.saveSettings = save
    await settings.load()
    await settings.whenWriteSettled()
    assert.equal(await late, undefined)
    assert.equal(platform.data.launchOptions[0].id, "B")
  },
)

test("subscriber failures cannot interrupt other views or change save outcomes", async (t) => {
  const reports = []
  const { platform, events, settings } = setup(t, {
    onSubscriberError: (error) => reports.push(error.message),
  })
  await settings.load()
  const observed = []
  const fail = () => {
    throw Error("listener")
  }
  const stop = settings.store.subscribe(fail)
  settings.saveError.subscribe(fail)
  settings.store.subscribe(({ currentVal }) => observed.push(currentVal))
  const edit = () =>
    settings.update((draft) => {
      draft.launchOptions.push({ id: "test" })
    })
  assert.deepEqual(await edit(), platform.data)
  assert.deepEqual(events, ["save"])
  assert.equal(observed.length, 2)
  assert.equal(reports.length, 3)
  platform.saveSettings = async () => {
    throw Error("host")
  }
  await assert.rejects(edit(), /host/)
  assert.equal(settings.saveError.state.message, "host")
  assert.deepEqual(observed.at(-1), platform.data)
  assert.equal(reports.length, 6)
  stop()
})
