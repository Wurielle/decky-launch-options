import assert from "node:assert/strict"
import test from "node:test"
import { backupsMachine, connect } from "../src/machines/backups.ts"
import { setup, profileKey } from "./core-fixture.mjs"
import { startMachine, settle } from "./machine-fixture.mjs"

const first = {
  key: profileKey,
  id: "1",
  date: "2026-03-01T10:00:00Z",
  command: "--custom",
}
const empty = { key: profileKey, id: "2", date: "unknown", command: "" }
const unrelated = { ...first, key: "library:other", command: "--other" }

test("reopening a failed list does not announce a cached error", async (t) => {
  const { store, settings, platform } = setup(t)
  const notices = []
  const open = () =>
    startMachine(t, backupsMachine, connect, {
      settings,
      platform,
      profileKey,
      capabilities: store.capabilities,
      onNotify: (n) => notices.push(n),
    })
  platform.listBackups = async () => {
    throw Error("once")
  }
  const a = open()
  await settle()
  a.actor.stop()
  platform.listBackups = async () => [first]
  const b = open()
  await settle()
  assert.deepEqual(b.api().backups, [first])
  assert.equal(notices.length, 1)
})

test("delete-all during the initial read never republishes a deleted row", async (t) => {
  const { store, settings, platform } = setup(t)
  const gate = Promise.withResolvers()
  let reads = 0
  platform.listBackups = async () => (++reads === 1 ? gate.promise : [])
  const { api } = startMachine(t, backupsMachine, connect, {
    settings,
    platform,
    profileKey,
    capabilities: store.capabilities,
  })
  await settle()
  await settings.deleteAllBackups(profileKey)
  gate.resolve([first])
  await settle()
  assert.equal(reads, 2)
  assert.equal(api().state, "ready")
  assert.deepEqual(api().backups, [])
})

test("headless actions enforce unsupported backup capabilities", async (t) => {
  const { store, settings, platform, events } = setup(t)
  await settings.load()
  platform.backups = [first]
  platform.copyToClipboard = async () => events.push("copy")
  const capabilities = {
    ...store.capabilities,
    originalLaunchOptions: false,
    copyCommand: false,
  }
  const { api } = startMachine(t, backupsMachine, connect, {
    settings,
    platform,
    profileKey,
    capabilities,
  })
  await settle()
  api().copy(first.id)
  api().restore(first.id)
  await settle()
  assert.deepEqual(events, [])
  assert.equal(api().state, "ready")
})

async function start(t, backups = [first, empty, unrelated]) {
  const fixture = setup(t)
  const { platform, settings } = fixture
  await settings.load()
  platform.backups = backups
  const notifications = []
  const restored = []
  const machine = startMachine(t, backupsMachine, connect, {
    capabilities: fixture.store.capabilities,
    settings,
    platform,
    profileKey,
    onNotify: (notification) => notifications.push(notification),
    onRestored: () =>
      restored.push(
        settings.persisted().profiles[profileKey].originalLaunchOptions,
      ),
  })
  assert.equal(machine.api().state, "loading")
  await settle()
  assert.equal(machine.api().state, "ready")
  return { ...fixture, ...machine, notifications, restored }
}

test("a removed backup's dialog cannot delete the next backup", async (t) => {
  const { api, settings, platform } = await start(t)
  api().requestDelete(first.id)
  await settle()
  const stale = api()
  await settings.deleteBackup(profileKey, first.id)
  await settle()
  api().requestDelete(empty.id)
  await settle()
  stale.confirm()
  stale.cancel()
  await settle()
  assert.deepEqual(platform.backups, [empty, unrelated])
  assert.equal(api().pendingConfirmation.backupId, empty.id)
  api().confirm()
  await settle()
  assert.deepEqual(platform.backups, [unrelated])
})

test("the observer tracks only this profile, updates an empty list and releases the query on stop", async (t) => {
  const { api, actor, settings } = await start(t, [unrelated])
  const query = settings.queryClient
    .getQueryCache()
    .find(settings.backupsQuery(profileKey))
  assert.equal(query.getObserversCount(), 1)
  assert.deepEqual(api().backups, [])
  await settings.saveBackup(profileKey, "--saved")
  await settle()
  assert.deepEqual(
    api().backups.map((item) => item.command),
    ["--saved"],
  )
  actor.stop()
  assert.equal(query.getObserversCount(), 0)
  settings.queryClient.setQueryData(query.queryKey, [])
  await settle()
  assert.equal(api().backups.length, 1)
})

test("restore saves the original command, including an empty one, without writing to the store", async (t) => {
  const { api, store, events, platform, notifications, restored } =
    await start(t)
  assert.deepEqual(api().backups, [first, empty])
  for (const backup of [first, empty]) {
    api().restore(backup.id)
    await settle()
    assert.equal(
      platform.data.profiles[profileKey].originalLaunchOptions,
      backup.command,
    )
    assert.deepEqual(notifications.at(-1), {
      tone: "success",
      title: "Backup restored",
      body: backup.command || "(empty)",
    })
  }
  assert.equal(store.command, "--custom")
  assert.deepEqual(restored, [first.command, ""])
  assert.deepEqual(events, ["save", "save"])
})

test("restore waits for persistence and ignores repeated actions across a backup refresh", async (t) => {
  const { api, settings, platform, restored, events } = await start(t)
  const gate = Promise.withResolvers()
  const save = platform.saveSettings.bind(platform)
  platform.saveSettings = async (data) => {
    await gate.promise
    await save(data)
  }
  api().restore(first.id)
  api().restore(first.id)
  await settle()
  settings.queryClient.setQueryData(
    settings.backupsQuery(profileKey).queryKey,
    [empty],
  )
  await settle()
  assert.equal(api().state, "restoring")
  assert.deepEqual(restored, [])
  api().restore(empty.id)
  gate.resolve()
  await settle()
  assert.deepEqual(restored, [first.command])
  assert.deepEqual(events, ["save"])
  assert.equal(api().state, "ready")
  assert.deepEqual(api().backups, [empty])
})

test("copy sends the raw command and handles a missing or rejecting clipboard", async (t) => {
  const { api, platform, notifications, events } = await start(t)
  const copied = []
  api().copy(first.id)
  await settle()
  platform.copyToClipboard = async () => {
    throw Error("denied")
  }
  api().copy(first.id)
  await settle()
  const failure = {
    tone: "error",
    title: "Copy failed",
    body: "Clipboard unavailable.",
  }
  assert.deepEqual(notifications, [failure, failure])
  platform.copyToClipboard = async (command) => copied.push(command)
  for (const backup of [first, empty]) {
    api().copy(backup.id)
    await settle()
    assert.deepEqual(notifications.at(-1), {
      tone: "success",
      title: "Copied to clipboard",
      body: backup.command || "(empty)",
    })
  }
  assert.deepEqual(copied, ["--custom", ""])
  assert.deepEqual(events, [])
})

test("only confirmation deletes the selected backup and refreshes the list", async (t) => {
  const { api, platform, events } = await start(t)
  api().requestDelete(first.id)
  await settle()
  const date = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(first.date))
  assert.equal(api().state, "confirmingDelete")
  assert.deepEqual(api().pendingConfirmation, {
    type: "deleteBackup",
    backupId: first.id,
    title: "Delete original launch options backup",
    description: `Do you want to delete the backup from ${date}?`,
  })
  api().restore(empty.id)
  api().cancel()
  api().confirm()
  await settle()
  assert.deepEqual(events, [])
  assert.equal(api().state, "ready")
  assert.equal(api().pendingConfirmation, null)
  assert.deepEqual(platform.backups, [first, empty, unrelated])
  api().requestDelete(empty.id)
  await settle()
  assert.equal(
    api().pendingConfirmation.description,
    "Do you want to delete the backup from unknown?",
  )
  api().cancel()
  api().requestDelete(first.id)
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().state, "ready")
  assert.equal(api().pendingConfirmation, null)
  assert.deepEqual(platform.backups, [empty, unrelated])
  assert.deepEqual(api().backups, [empty])
})

test("revoking backup support retires a pending deletion without a host call", async (t) => {
  const { api, store, platform } = await start(t)
  let calls = 0
  platform.deleteBackup = async () => calls++
  api().requestDelete(first.id)
  await settle()
  assert.equal(api().state, "confirmingDelete")
  store.capabilities.backups = false
  api().confirm()
  await settle()
  assert.equal(api().state, "ready")
  assert.equal(api().pendingConfirmation, null)
  assert.equal(calls, 0)
  assert.deepEqual(api().backups, [first, empty])
})

test("cache changes retain a valid confirmation and dismiss a stale one", async (t) => {
  const { api, settings, platform, events, notifications } = await start(t)
  const { queryKey } = settings.backupsQuery(profileKey)
  api().requestDelete(first.id)
  await settle()
  settings.queryClient.setQueryData(queryKey, [first])
  await settle()
  assert.equal(api().state, "confirmingDelete")
  assert.deepEqual(api().backups, [first])
  settings.queryClient.setQueryData(queryKey, [])
  await settle()
  assert.equal(api().state, "ready")
  assert.equal(api().pendingConfirmation, null)
  api().confirm()
  api().restore(first.id)
  api().copy(first.id)
  api().requestDelete(first.id)
  await settle()
  assert.equal(api().state, "ready")
  assert.deepEqual(events, [])
  assert.deepEqual(notifications, [])
  assert.equal(platform.backups.length, 3)
})

for (const change of [{ date: "2026-03-02" }, { command: "--replacement" }]) {
  test(`an old confirmation cannot follow a changed ${Object.keys(change)[0]} under the same backup ID`, async (t) => {
    const { api, settings, platform, restored } = await start(t)
    const menu = api()
    menu.requestDelete(first.id)
    await settle()
    const dialog = api()
    const replacement = { ...first, ...change }
    platform.backups = [replacement]
    await settings.queryClient.fetchQuery(settings.backupsQuery(profileKey))
    await settle()
    assert.equal(api().pendingConfirmation, null)
    dialog.confirm()
    menu.restore(first.id)
    await settle()
    assert.deepEqual(restored, [])
    assert.deepEqual(platform.backups, [replacement])
    api().requestDelete(first.id)
    await settle()
    const valid = api()
    await settings.queryClient.fetchQuery(settings.backupsQuery(profileKey))
    await settle()
    assert.equal(api().pendingConfirmation.backupId, first.id)
    valid.confirm()
    await settle()
    assert.deepEqual(platform.backups, [])
  })
}

test("confirm rechecks the current cache even before the replacement observer runs", async (t) => {
  const { api, settings, platform } = await start(t)
  api().requestDelete(first.id)
  await settle()
  api().confirm()
  platform.backups = [{ ...first, command: "--replacement" }]
  settings.queryClient.setQueryData(
    settings.backupsQuery(profileKey).queryKey,
    platform.backups,
  )
  await settle()
  assert.equal(platform.backups[0].command, "--replacement")
  assert.equal(api().pendingConfirmation, null)
})

test("restore and delete failures preserve data and never notify success", async (t) => {
  const { api, platform, settings, notifications, restored } = await start(t)
  platform.saveSettings = async () => {
    throw Error("offline")
  }
  platform.deleteBackup = async () => {
    throw Error("read-only")
  }
  api().restore(first.id)
  await settle()
  assert.deepEqual(restored, [])
  assert.equal(settings.actions.getAppOriginalLaunchOptions(profileKey), "")
  api().requestDelete(first.id)
  await settle()
  api().confirm()
  await settle()
  assert.equal(api().state, "ready")
  assert.deepEqual(api().backups, [first, empty])
  assert.deepEqual(
    notifications.map(({ tone, title }) => [tone, title]),
    [
      ["error", "Restore failed"],
      ["error", "Delete failed"],
    ],
  )
  assert.match(notifications[0].body, /offline/)
  assert.match(notifications[1].body, /read-only/)
})

test("a query failure leaves loading, reports once and recovers after invalidation", async (t) => {
  const { platform, settings, store } = setup(t)
  await settings.load()
  const notifications = []
  const list = platform.listBackups
  platform.listBackups = async () => {
    throw Error("unavailable")
  }
  const { api } = startMachine(t, backupsMachine, connect, {
    capabilities: store.capabilities,
    settings,
    platform,
    profileKey,
    onNotify: (notification) => notifications.push(notification),
  })
  await settle()
  assert.equal(api().state, "ready")
  assert.deepEqual(api().backups, [])
  assert.deepEqual(notifications, [
    { tone: "error", title: "Failed to load backups", body: "unavailable" },
  ])
  platform.listBackups = list
  await settings.saveBackup(profileKey, "--recovered")
  await settle()
  assert.equal(api().backups[0].command, "--recovered")
  assert.equal(notifications.length, 1)
})

test("inline errors support repeated Reload without stale rows or duplicate alerts", async (t) => {
  const { platform, settings, store } = setup(t)
  const notifications = []
  const permission = Error("Permission denied")
  let reads = 0
  platform.listBackups = async () => {
    reads++
    throw permission
  }
  const { api } = startMachine(t, backupsMachine, connect, {
    capabilities: store.capabilities,
    settings,
    platform,
    profileKey,
    inlineLoadError: true,
    onNotify: (n) => notifications.push(n),
  })
  await settle()
  for (let attempt = 1; attempt <= 2; attempt++) {
    assert.equal(api().loadError, "Failed to load backups. Permission denied")
    assert.equal(reads, attempt)
    if (attempt === 1) {
      api().reload()
      await settle()
    }
  }
  const gate = Promise.withResolvers()
  platform.listBackups = () => gate.promise
  api().reload()
  await settle()
  assert.equal(api().state, "loading")
  gate.resolve([first])
  await settle()
  assert.equal(api().loadError, null)
  assert.deepEqual(api().backups, [first])

  platform.listBackups = async () => {
    throw permission
  }
  await settings.queryClient.invalidateQueries()
  await settle()
  assert.deepEqual(api().backups, [])
  assert.equal(api().loadError, "Failed to load backups. Permission denied")
  platform.listBackups = async () => []
  api().reload()
  await settle()
  assert.equal(api().loadError, null)
  assert.deepEqual(api().backups, [])
  assert.deepEqual(notifications, [])
})

test("a resolved delete RPC that leaves the file in place reports failure", async (t) => {
  const { api, settings, platform, notifications } = await start(t)
  platform.deleteBackup = async () => {}
  platform.deleteAllBackups = async () => {
    platform.backups = [first, unrelated]
  }
  api().requestDelete(first.id)
  await settle()
  api().confirm()
  await settle()
  assert.equal(notifications.at(-1).title, "Delete failed")
  assert.equal(notifications.at(-1).tone, "error")
  assert.deepEqual(api().backups, [first, empty])
  await assert.rejects(settings.deleteAllBackups(profileKey), /delete/)
  await settle()
  assert.deepEqual(api().backups, [first])
})

test("overlapping deletions verify fresh rows without restoring or reporting a deleted backup", async (t) => {
  const { api, platform, notifications, restored } = await start(t)
  const gate = Promise.withResolvers()
  const list = platform.listBackups
  platform.listBackups = () => {
    platform.listBackups = list
    return gate.promise
  }
  for (const backup of [first, empty]) {
    api().requestDelete(backup.id)
    await settle()
    api().confirm()
    await settle()
    api().restore(backup.id)
    await settle()
  }
  gate.resolve([empty])
  await settle()
  assert.deepEqual(platform.backups, [unrelated])
  assert.deepEqual(api().backups, [])
  assert.deepEqual(notifications, [])
  assert.deepEqual(restored, [])
})

for (const all of [false, true]) {
  test(
    `an earlier verification cannot re-enable a deletion awaiting its reply (all=${all})`,
    { timeout: 2000 },
    async (t) => {
      const { api, settings, platform, restored, events } = await start(t)
      const stale = Promise.withResolvers()
      const reply = Promise.withResolvers()
      const list = platform.listBackups
      platform.listBackups = () => {
        platform.listBackups = list
        return stale.promise
      }
      platform.copyToClipboard = async () => events.push("copy")
      const a = settings.deleteBackup(profileKey, first.id)
      await settle()
      const menu = api()
      const method = all ? "deleteAllBackups" : "deleteBackup"
      const remove = platform[method].bind(platform)
      platform[method] = async (...args) => {
        await remove(...args)
        await reply.promise
      }
      const b = settings[method](profileKey, empty.id)
      await settle()
      assert.deepEqual(platform.backups, [unrelated])
      assert.deepEqual(api().backups, [])
      stale.resolve([empty])
      await a
      await settle()
      assert.deepEqual(api().backups, [])
      menu.restore(empty.id)
      menu.copy(empty.id)
      menu.requestDelete(empty.id)
      await settle()
      assert.deepEqual(restored, [])
      assert.deepEqual(events, [])
      assert.equal(api().pendingConfirmation, null)
      reply.resolve()
      await b
      assert.deepEqual(api().backups, [])
    },
  )
}

test(
  "Apply waits for history confirmation after a clear",
  { timeout: 2000 },
  async (t) => {
    const { settings, platform, sync, store, events } = await start(t)
    const clear = Promise.withResolvers()
    const history = Promise.withResolvers()
    platform.deleteAllBackups = async () => {
      platform.backups = []
      await clear.promise
    }
    platform.saveBackup = () => {
      events.push("backup")
      return history.promise
    }
    const clearing = settings.deleteAllBackups(profileKey)
    const applying = sync.autoApplyIfEligible(store.snapshot().appId)
    await settle()
    assert.deepEqual(events, [])
    clear.resolve()
    await clearing
    await settle()
    assert.deepEqual(events, ["backup"])
    history.resolve()
    await applying
    assert.deepEqual(events, ["backup", "save", "write"])
  },
)

test("cancelling the opening read cannot publish cached backups before verification", async (t) => {
  const { actor, settings, store, platform } = await start(t)
  actor.stop()
  const opening = Promise.withResolvers()
  const verify = Promise.withResolvers()
  let reads = 0
  platform.listBackups = () =>
    ++reads === 1 ? opening.promise : verify.promise
  const { api } = startMachine(t, backupsMachine, connect, {
    settings,
    platform,
    profileKey,
    capabilities: store.capabilities,
  })
  await settle()
  const deleted = settings.deleteAllBackups(profileKey)
  await settle()
  assert.deepEqual(api().backups, [])
  api().restore(first.id)
  await settle()
  assert.equal(settings.persisted().profiles[profileKey], undefined)
  verify.resolve([])
  await deleted
  opening.resolve([first])
  await settle()
  assert.deepEqual(api().backups, [])
})

test("reopening during an abandoned read starts a new read", async (t) => {
  const { settings, platform, store } = setup(t)
  const gate = Promise.withResolvers()
  let reads = 0
  platform.listBackups = async () => (++reads === 1 ? gate.promise : [empty])
  const open = () =>
    startMachine(t, backupsMachine, connect, {
      settings,
      platform,
      profileKey,
      capabilities: store.capabilities,
    })
  const old = open()
  await settle()
  old.actor.stop()
  const { api } = open()
  await settle()
  gate.resolve([first])
  await settle()
  assert.deepEqual(api().backups, [empty])
})

test("successive list replacements keep each deletion's verification independent", async (t) => {
  const rows = Array.from({ length: 5 }, (_, i) => ({
    ...first,
    id: String(i),
  }))
  const { settings, platform, api } = await start(t, rows)
  const gates = []
  platform.listBackups = async () => {
    const gate = Promise.withResolvers()
    gates.push(gate)
    return gate.promise
  }
  const remove = platform.deleteBackup.bind(platform)
  platform.deleteBackup = async (key, id) => {
    if (id !== "2") await remove(key, id)
  }
  const deletions = []
  for (const { id } of rows) {
    const pending = settings.deleteBackup(profileKey, id)
    deletions.push(
      id === "2"
        ? assert.rejects(pending, /Could not delete/)
        : assert.doesNotReject(pending),
    )
    await settle()
  }
  gates.at(-1).resolve([rows[2]])
  await Promise.all(deletions)
  for (const gate of gates) gate.resolve(rows)
  await settle()
  assert.deepEqual(api().backups, [rows[2]])
})

for (const all of [false, true]) {
  test(`late deletion refreshes the active list after timeout (all=${all})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const { api, settings, platform, restored } = await start(t)
    const method = all ? "deleteAllBackups" : "deleteBackup"
    const remove = platform[method].bind(platform)
    const gate = Promise.withResolvers()
    platform[method] = async (...args) => {
      await gate.promise
      await remove(...args)
    }
    const failed = assert.rejects(
      settings[method](profileKey, first.id),
      /timed out/,
    )
    t.mock.timers.tick(5000)
    await failed
    gate.resolve()
    await settle()
    api().restore(first.id)
    await settle()
    assert.deepEqual(restored, [])
    assert.deepEqual(api().backups, all ? [] : [empty])
  })
}

test("an inactive backup query cannot restore deleted items while reopening", async (t) => {
  const { actor, settings, store, platform } = await start(t)
  actor.stop()
  await settings.deleteAllBackups(profileKey)
  const gate = Promise.withResolvers()
  platform.listBackups = () => gate.promise
  const { api } = startMachine(t, backupsMachine, connect, {
    settings,
    platform,
    profileKey,
    capabilities: store.capabilities,
  })
  await settle()
  assert.equal(api().state, "loading")
  api().restore(first.id)
  await settle()
  assert.equal(settings.persisted().profiles[profileKey], undefined)
  gate.resolve([])
  await settle()
  assert.equal(api().state, "ready")
  assert.deepEqual(api().backups, [])
})

test("reopening a cached list requires a fresh read even when the data is unchanged", async (t) => {
  const { actor, settings, store, platform } = await start(t)
  actor.stop()
  const gate = Promise.withResolvers()
  platform.listBackups = () => gate.promise
  const { api } = startMachine(t, backupsMachine, connect, {
    settings,
    platform,
    profileKey,
    capabilities: store.capabilities,
  })
  await settle()
  assert.equal(api().state, "loading")
  assert.deepEqual(api().backups, [])
  gate.resolve([first, empty])
  await settle()
  assert.equal(api().state, "ready")
  assert.deepEqual(api().backups, [first, empty])
})

for (const all of [false, true]) {
  for (const timeout of [false, true]) {
    test(`an ambiguous delete retires stale actions (all=${all}, timeout=${timeout})`, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] })
      const { api, settings, platform, restored } = await start(t)
      const method = all ? "deleteAllBackups" : "deleteBackup"
      const gate = Promise.withResolvers()
      const remove = platform[method].bind(platform)
      platform[method] = async (...args) => {
        await remove(...args)
        if (timeout) await gate.promise
        throw Error("connection lost")
      }
      const failed = assert.rejects(
        settings[method](profileKey, first.id),
        timeout ? /timed out/ : /connection lost/,
      )
      await settle()
      if (timeout) {
        assert.deepEqual(api().backups, all ? [] : [empty])
        t.mock.timers.tick(5000)
      }
      await failed
      await settle()
      api().restore(first.id)
      await settle()
      assert.deepEqual(restored, [])
      assert.deepEqual(api().backups, all ? [] : [empty])
      gate.resolve()
      await settle()
      await settings.saveBackup(profileKey, "--fresh")
      await settle()
      assert.equal(api().backups.at(-1).command, "--fresh")
    })
  }
}

test("a new recovery point waits for this profile's delete-all verification", async (t) => {
  const { api, platform, settings } = await start(t)
  const gate = Promise.withResolvers()
  const list = platform.listBackups
  platform.listBackups = () => {
    platform.listBackups = list
    return gate.promise
  }
  const removal = settings.deleteAllBackups(profileKey)
  await settle()
  const addition = settings.saveBackup(profileKey, "--fresh")
  await settings.saveBackup("another", "--other")
  assert.equal(platform.backups.at(-1).command, "--other")
  assert.ok(!platform.backups.some(({ key }) => key === profileKey))
  gate.resolve([])
  await Promise.all([removal, addition])
  await settle()
  assert.deepEqual(
    api().backups.map(({ command }) => command),
    ["--fresh"],
  )
})

test("a restore confirmed after a durability error completes with one warning", async (t) => {
  const { api, platform, notifications, restored } = await start(t)
  const save = platform.saveSettings.bind(platform)
  platform.saveSettings = async (data) => {
    await save(data)
    throw Error("durability failed")
  }
  api().restore(first.id)
  await settle()
  assert.deepEqual(restored, [first.command])
  assert.equal(api().state, "ready")
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].tone, "error")
  assert.match(notifications[0].title, /restored.*warning/i)
  assert.match(notifications[0].body, /durability failed/)
})

test("a restore confirmed after timeout completes once when the write lands", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { api, platform, notifications, restored } = await start(t)
  const gate = Promise.withResolvers()
  const save = platform.saveSettings.bind(platform)
  platform.saveSettings = async (data) => {
    await gate.promise
    await save(data)
  }
  api().restore(first.id)
  await settle()
  t.mock.timers.tick(5000)
  await settle()
  assert.deepEqual(restored, [])
  assert.equal(api().state, "ready")
  assert.match(notifications[0].title, /unconfirmed/)
  gate.resolve()
  await settle()
  assert.deepEqual(restored, [first.command])
  assert.equal(notifications.at(-1).tone, "success")
})

for (const [operation, method, title] of [
  ["restore", "saveSettings", "Restore failed"],
  ["copy", "copyToClipboard", "Copy failed"],
  ["requestDelete", "deleteBackup", "Delete failed"],
]) {
  test(`${operation} still reports a host failure once after closing the list`, async (t) => {
    const { api, actor, platform, notifications, restored } = await start(t)
    const gate = Promise.withResolvers()
    let calls = 0
    platform[method] = () => {
      calls++
      return gate.promise
    }
    api()[operation](first.id)
    await settle()
    if (operation === "requestDelete") {
      api().confirm()
      await settle()
    }
    assert.equal(calls, 1)
    actor.stop()
    gate.reject(Error("offline"))
    await settle()
    assert.deepEqual(
      notifications.map((n) => [n.tone, n.title]),
      [["error", title]],
    )
    assert.deepEqual(restored, [])
  })
}

for (const closed of [true, false]) {
  test(`late Restore notifies without closing a newer confirmation (closed=${closed})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const { api, actor, settings, platform, store, notifications, restored } =
      await start(t)
    const gate = Promise.withResolvers()
    const save = platform.saveSettings.bind(platform)
    platform.saveSettings = async (data) => {
      await gate.promise
      await save(data)
    }
    api().restore(first.id)
    await settle()
    t.mock.timers.tick(5000)
    await settle()
    if (closed) actor.stop()
    const current = closed
      ? startMachine(t, backupsMachine, connect, {
          settings,
          platform,
          profileKey,
          capabilities: store.capabilities,
          onRestored: () => restored.push("replacement"),
        }).api
      : api
    await settle()
    current().requestDelete(empty.id)
    await settle()
    assert.equal(current().state, "confirmingDelete")
    gate.resolve()
    await settle()
    assert.equal(
      platform.data.profiles[profileKey].originalLaunchOptions,
      first.command,
    )
    assert.deepEqual(
      notifications.map((n) => n.title),
      ["Backup restore unconfirmed", "Backup restored"],
    )
    assert.deepEqual(restored, [])
    assert.equal(current().pendingConfirmation.backupId, empty.id)
  })
}

test("a same-turn Restore cannot run ahead of the delete observer", async (t) => {
  const { api, restored, events } = await start(t)
  api().requestDelete(first.id)
  await settle()
  api().confirm()
  api().restore(first.id)
  await settle()
  assert.deepEqual(restored, [])
  assert.deepEqual(events, [])
  assert.deepEqual(api().backups, [empty])
})

test("a missing delete-all reply releases later history saves at the deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { platform, settings, api } = await start(t)
  const reply = Promise.withResolvers()
  platform.deleteAllBackups = async () => {
    platform.backups = []
    await reply.promise
  }
  const timedOut = assert.rejects(
    settings.deleteAllBackups(profileKey),
    /timed out/,
  )
  const saving = settings.saveBackup(profileKey, "--later")
  await settle()
  assert.deepEqual(platform.backups, [])
  t.mock.timers.tick(5000)
  await Promise.all([timedOut, saving])
  reply.resolve()
  await settle()
  assert.deepEqual(
    api().backups.map(({ command }) => command),
    ["--later"],
  )
})
