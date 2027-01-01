import assert from "node:assert/strict"
import test from "node:test"
import { backupsMachine, connect } from "../src/machines/backups.ts"
import {
  appLaunchOptionsMachine,
  connect as connectApp,
} from "../src/machines/app-launch-options.ts"
import { createSettingsService } from "../src/settings-service.ts"
import { appId, profileKey, setup } from "./core-fixture.mjs"
import { startMachine, settle } from "./machine-fixture.mjs"

const row = { key: profileKey, id: "old", command: "first", date: "2026-01-02" }

async function open(t, settings, platform, store) {
  const notices = [],
    restored = []
  const { api, actor } = startMachine(t, backupsMachine, connect, {
    settings,
    platform,
    capabilities: store.capabilities,
    profileKey,
    onNotify: (n) => notices.push(n.tone),
    onRestored: () => restored.push(true),
  })
  await settle()
  return { api, actor, notices, restored }
}

for (const command of ["first", ""]) {
  test(
    `Restore verifies even an unchanged cached Original against the opening read (${command || "empty"})`,
    { timeout: 2000 },
    async (t) => {
      const { settings, platform, store, events } = setup(t)
      platform.data = {
        profiles: {
          [profileKey]: { state: {}, originalLaunchOptions: command },
        },
      }
      platform.backups = [{ ...row, command }]
      await settings.load()
      platform.data.profiles[profileKey].originalLaunchOptions = "different"
      const gate = Promise.withResolvers()
      const read = platform.loadSettings
      platform.loadSettings = async () => {
        platform.loadSettings = read
        await gate.promise
        return read.call(platform)
      }
      const opening = settings.load()
      const { api, notices, restored } = await open(
        t,
        settings,
        platform,
        store,
      )
      api().restore(row.id)
      await settle()
      assert.equal(api().state, "restoring")
      assert.deepEqual(restored, [])
      assert.deepEqual(notices, [])
      gate.resolve()
      await opening
      await settle()
      assert.deepEqual(notices, ["error"])
      assert.deepEqual(restored, [])
      assert.deepEqual(events, [])
      assert.equal(
        settings.actions.getAppOriginalLaunchOptions(profileKey),
        "different",
      )
      api().restore(row.id)
      await settle()
      assert.equal(
        platform.data.profiles[profileKey].originalLaunchOptions,
        command,
      )
      assert.deepEqual(restored, [true])
      assert.deepEqual(events, ["save"])
    },
  )
}

test("Restore of a verified match succeeds without submitting or republishing an edit", async (t) => {
  const { settings, platform, store, events } = setup(t)
  platform.data = {
    profiles: {
      [profileKey]: { state: {}, originalLaunchOptions: row.command },
    },
  }
  platform.backups = [row]
  await settings.load()
  const { api, restored } = await open(t, settings, platform, store)
  let changes = 0
  const stop = settings.store.subscribe(() => changes++)
  api().restore(row.id)
  await settle()
  stop()
  assert.deepEqual(restored, [true])
  assert.deepEqual(events, [])
  assert.equal(changes, 0)
})

test(
  "Delete All verifies unfiltered rows even if a pending single delete hides the only survivor",
  { timeout: 2000 },
  async (t) => {
    const { settings, platform, store, events } = setup(t)
    platform.backups = [row, { ...row, id: "another" }]
    await settings.load()
    const { api } = await open(t, settings, platform, store)
    const menu = api()
    const reply = Promise.withResolvers()
    platform.deleteBackup = () => reply.promise
    const single = assert.rejects(
      settings.deleteBackup(profileKey, row.id),
      /Could not delete/,
    )
    platform.deleteAllBackups = async () => {
      platform.backups = [row]
    }
    await assert.rejects(
      settings.deleteAllBackups(profileKey),
      /Could not delete/,
    )
    await settle()
    assert.deepEqual(api().backups, [])
    menu.restore(row.id)
    await settle()
    assert.deepEqual(events, [])
    reply.resolve()
    await single
    await settle()
    assert.deepEqual(api().backups, [row])
  },
)

test(
  "an opening read settling alongside Delete All stays retired through verification",
  { timeout: 2000 },
  async (t) => {
    const { settings, platform, store, events } = setup(t)
    await settings.load()
    const opening = Promise.withResolvers()
    const verification = Promise.withResolvers()
    const deletion = Promise.withResolvers()
    let reads = 0
    platform.listBackups = () =>
      ++reads === 1 ? opening.promise : verification.promise
    platform.deleteAllBackups = () => deletion.promise
    const { api } = await open(t, settings, platform, store)
    const clear = settings.deleteAllBackups(profileKey)
    opening.resolve([row])
    deletion.resolve()
    await settle()
    assert.equal(reads, 2)
    assert.deepEqual(api().backups, [])
    api().restore(row.id)
    await settle()
    assert.deepEqual(events, [])
    verification.resolve([])
    await clear
  },
)

async function bundles(t) {
  const { platform, settings, store, events } = setup(t)
  settings.dispose()
  const fence = {}
  const old = createSettingsService(platform, undefined, { fence })
  platform.backups = [row]
  const replacement = await import("../src/settings-service.ts?next")
  const reload = async () => {
    old.dispose()
    const adapter = {
      loadSettings: () => platform.loadSettings(),
      saveSettings: (data) => platform.saveSettings(data),
      listBackups: (key) => platform.listBackups(key),
      saveBackup: (key, command) => platform.saveBackup(key, command),
      deleteAllBackups: (key) => platform.deleteAllBackups(key),
    }
    const next = replacement.createSettingsService(adapter, undefined, {
      fence,
    })
    t.after(() => next.dispose())
    await next.load()
    return { next, ...(await open(t, next, adapter, store)) }
  }
  return { old, reload, platform, store, events }
}

for (const replace of [false, true]) {
  test(`a closed Restore reports completion only for its live owner (reload=${replace})`, async (t) => {
    const { old, reload, platform, store } = await bundles(t)
    t.after(() => old.dispose())
    await old.load()
    const { api, actor, notices, restored } = await open(
      t,
      old,
      platform,
      store,
    )
    const save = platform.saveSettings.bind(platform)
    const gate = Promise.withResolvers()
    platform.saveSettings = async (data) => {
      platform.saveSettings = save
      await gate.promise
      await save(data)
    }
    api().restore(row.id)
    await settle()
    actor.stop()
    let owner = old
    if (replace) {
      platform.data = {
        profiles: {
          [profileKey]: { state: {}, originalLaunchOptions: "replacement" },
        },
      }
      owner = (await reload()).next
    }
    gate.resolve()
    await owner.whenWriteSettled()
    await settle()
    assert.deepEqual(restored, [])
    assert.deepEqual(notices, replace ? [] : ["success"])
    assert.equal(
      platform.data.profiles[profileKey].originalLaunchOptions,
      replace ? "replacement" : row.command,
    )
  })
}

for (const reload of [false, true]) {
  test(
    `confirmed Delete All waits for an earlier backup (reload=${reload})`,
    { timeout: 2000 },
    async (t) => {
      const fixture = setup(t)
      const { settings, platform } = fixture
      const gate = Promise.withResolvers()
      const save = platform.saveBackup.bind(platform)
      platform.saveBackup = async (...args) => {
        platform.saveBackup = save
        await gate.promise
        await save(...args)
      }
      const saving = settings.saveBackup(profileKey, "earlier")
      let owner = settings
      if (reload) {
        settings.dispose()
        owner = createSettingsService(platform)
        t.after(() => owner.dispose())
        await owner.load()
      }
      const notices = []
      const { api } = startMachine(t, appLaunchOptionsMachine, connectApp, {
        ...fixture,
        settings: owner,
        appId,
        appName: reload ? undefined : "Night Flight",
        onNotify: (n) => notices.push(n),
      })
      await settle()
      api().requestDeleteAllBackups()
      await settle()
      api().confirm()
      await settle()
      assert.equal(api().state, "applying")
      assert.deepEqual(notices, [])
      const later = owner.saveBackup(profileKey, "later")
      await owner.saveBackup("other", "unrelated")
      assert.deepEqual(
        platform.backups.map((b) => b.command),
        ["unrelated"],
      )
      gate.resolve()
      await Promise.all([saving, later])
      await settle()
      assert.deepEqual(notices, [
        {
          tone: "success",
          title: "Deleted original launch options backups",
          body: reload
            ? "All original launch options backups for this app have been deleted."
            : "All original launch options backups for Night Flight have been deleted.",
        },
      ])
      assert.deepEqual(
        platform.backups.map((b) => b.command),
        ["unrelated", "later"],
      )
    },
  )
}

test("an expired wait for earlier history never sends a delayed purge", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { old, reload, platform } = await bundles(t)
  const gate = Promise.withResolvers()
  const save = platform.saveBackup.bind(platform)
  platform.saveBackup = async (...args) => {
    platform.saveBackup = save
    await gate.promise
    await save(...args)
  }
  const saving = assert.rejects(
    old.saveBackup(profileKey, "earlier"),
    /Saving backup timed out/,
  )
  const { next, api } = await reload()
  let clears = 0
  const clear = platform.deleteAllBackups.bind(platform)
  platform.deleteAllBackups = async (key) => {
    clears++
    await clear(key)
  }
  const failed = assert.rejects(
    next.deleteAllBackups(profileKey),
    /backup saves timed out/,
  )
  const later = next.saveBackup(profileKey, "later")
  await settle()
  assert.deepEqual(api().backups, [])
  t.mock.timers.tick(5000)
  await Promise.all([failed, later, saving])
  gate.resolve()
  await settle()
  assert.equal(clears, 0)
  assert.deepEqual(
    api().backups.map((b) => b.command),
    [row.command, "later", "earlier"],
  )
  await next.deleteAllBackups(profileKey)
  assert.equal(clears, 1)
  assert.deepEqual(platform.backups, [])
})

for (const outcome of ["success", "refused", "timeout"]) {
  test(
    `a previous bundle's clear orders new history writes and refreshes the current list (${outcome})`,
    { timeout: 2000 },
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] })
      const { old, reload, platform, events } = await bundles(t)
      const gate = Promise.withResolvers()
      platform.deleteAllBackups = async () => {
        await gate.promise
        if (outcome === "refused") throw Error("refused")
        platform.backups = []
      }
      const request = old.deleteAllBackups(profileKey)
      const clearing =
        outcome === "success"
          ? request
          : assert.rejects(request, /refused|timed out/)
      const { next, api } = await reload()
      assert.deepEqual(api().backups, [])
      const saving = next.saveBackup(profileKey, "fresh")
      await settle()
      assert.deepEqual(events, [])
      if (outcome === "timeout") t.mock.timers.tick(5000)
      else gate.resolve()
      await Promise.all([clearing, saving])
      await settle()
      assert.deepEqual(events, ["backup"])
      assert.equal(platform.backups.at(-1).command, "fresh")
      assert.deepEqual(api().backups, platform.backups)
      if (outcome === "timeout") {
        // The deadline deliberately releases writers. Even if the host later
        // erases the new row, the replacement must retire all stale actions.
        const menu = api()
        gate.resolve()
        await settle()
        assert.deepEqual(api().backups, [])
        menu.restore("1")
        await settle()
        assert.deepEqual(events, ["backup"])
      } else {
        assert.deepEqual(
          platform.backups.map((item) => item.command),
          outcome === "success" ? ["fresh"] : ["first", "fresh"],
        )
      }
    },
  )
}

test("a late save from a disposed bundle refreshes an open replacement list", async (t) => {
  const { old, reload, platform } = await bundles(t)
  const gate = Promise.withResolvers()
  const save = platform.saveBackup.bind(platform)
  platform.saveBackup = async (...args) => {
    await gate.promise
    await save(...args)
  }
  const saving = old.saveBackup(profileKey, "late")
  const { api } = await reload()
  assert.deepEqual(api().backups, [row])
  gate.resolve()
  await saving
  await settle()
  assert.deepEqual(
    api().backups.map((item) => item.command),
    ["first", "late"],
  )
})
