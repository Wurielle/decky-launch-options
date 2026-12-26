import assert from "node:assert/strict"
import test from "node:test"
import { createSettingsService } from "../src/core/settings-service.ts"
import * as backups from "../src/core/machines/backups.ts"
import * as imports from "../src/core/machines/recipe-import.ts"
import { setup, profileKey } from "./core-fixture.mjs"
import { settle, startMachine } from "./machine-fixture.mjs"

const library = (id) => ({
  launchOptions: [{ id }],
  profiles: { [profileKey]: { state: {}, originalLaunchOptions: id } },
})

async function open(t) {
  const { settings, platform, store, events } = setup(t)
  platform.data = library("A")
  await settings.load()
  const apply = platform.saveSettings.bind(platform)
  const gate = Promise.withResolvers()
  platform.saveSettings = async (data) => {
    platform.saveSettings = apply
    await gate.promise
    await apply(data)
  }
  return { settings, platform, store, events, gate }
}

for (const outcome of ["repair", "reload", "newer", "unchanged"]) {
  test(
    `a rejected write retains its recovery record through a read outage (${outcome})`,
    { timeout: 2000 },
    async (t) => {
      const { settings, platform, gate, events } = await open(t)
      const write = platform.saveSettings
      const read = platform.loadSettings.bind(platform)
      platform.saveSettings = async (data) => {
        await write(data)
        let failures = outcome === "reload" ? 3 : 1
        platform.loadSettings = async () => {
          if (failures-- > 0) throw Error("verification offline")
          if (outcome === "newer") platform.data = library("C")
          platform.loadSettings = read
          return read()
        }
        throw Error("directory sync failed")
      }
      settings.actions.setAppOverrideCommand(profileKey, "submitted")
      const failed = settings.flush().catch((error) => error)
      await settle()
      if (outcome !== "unchanged") {
        platform.data = library("B")
        await settings.load()
      }
      settings.actions.setAppOriginalLaunchOptions("queued", "stale")
      const queued = settings.flush().catch((error) => error)
      gate.resolve()
      const error = await failed
      assert.match(error.message, /unconfirmed.*directory sync failed/)
      assert.equal(settings.committedSettings(error), undefined)
      const late = settings.lateCommit(error)
      assert.ok(late)
      const refused = await queued
      assert.match(refused.message, /pending/)
      assert.equal(settings.lateCommit(refused), undefined)
      await settle()
      let owner = settings
      if (outcome === "reload") {
        assert.equal(settings.isWritePending(), true)
        settings.dispose()
        owner = createSettingsService(platform)
        t.after(() => owner.dispose())
      }
      await owner.whenWriteSettled()
      const saved = await late
      if (outcome === "unchanged")
        assert.match(settings.lateWarning(error), /directory sync failed/)
      else assert.equal(settings.lateWarning(error), undefined)
      const expected =
        outcome === "unchanged" ? "A" : outcome === "newer" ? "C" : "B"
      assert.equal(
        saved?.profiles[profileKey].overrideCommand,
        outcome === "unchanged" ? "submitted" : undefined,
      )
      assert.equal(
        platform.data.profiles[profileKey].originalLaunchOptions,
        expected,
      )
      assert.equal(platform.data.profiles.queued, undefined)
      assert.equal(owner.store.state.launchOptions[0].id, expected)
      assert.equal(events.length, expected === "B" ? 2 : 1)
      assert.equal(owner.isWritePending(), false)
    },
  )
}

test("failed preflight has neither a recovery write nor a completion", async (t) => {
  const { settings, platform, events } = await open(t)
  platform.loadSettings = async () => {
    throw Error("preflight offline")
  }
  const error = await settings
    .update((draft) => {
      draft.launchOptions = []
    })
    .catch((error) => error)
  assert.match(error.message, /preflight offline/)
  assert.equal(settings.isWritePending(), false)
  assert.equal(settings.lateCommit(error), undefined)
  assert.equal(settings.committedSettings(error), undefined)
  assert.deepEqual(events, [])
})

test("Original conflicts include new profiles but exclude the expected write", async (t) => {
  const { settings, platform, gate } = await open(t)
  settings.actions.setAppOriginalLaunchOptions(profileKey, "submitted")
  const stale = assert.rejects(settings.flush(), /changed externally/)
  await settle()
  platform.data = structuredClone(settings.inFlightSettings())
  await settings.load()
  assert.equal(settings.hasOriginalConflict(profileKey), false)
  platform.data = library("B")
  platform.data.profiles.other = { state: {}, originalLaunchOptions: "new" }
  await settings.load()
  platform.data = structuredClone(settings.inFlightSettings())
  await settings.load()
  assert.equal(settings.hasOriginalConflict(profileKey), true)
  assert.equal(settings.hasOriginalConflict("other"), true)
  assert.equal(settings.hasOriginalConflict("unrelated"), false)
  gate.resolve()
  await stale
  assert.equal(settings.hasOriginalConflict(profileKey), false)
  assert.equal(settings.hasOriginalConflict("other"), false)
  assert.equal(
    settings.persisted().profiles[profileKey].originalLaunchOptions,
    "B",
  )
})

for (const restore of [false, true]) {
  for (const scenario of [
    "verification recovery",
    "late acknowledgement",
    "late durability failure",
  ]) {
    const timeout = scenario !== "verification recovery"
    const warning = scenario === "late durability failure"
    for (const replaced of [false, true]) {
      test(
        `${restore ? "Restore" : "Import"} waits for ${scenario} (replacement=${replaced})`,
        { timeout: 2000 },
        async (t) => {
          t.mock.timers.enable({ apis: ["setTimeout"] })
          const { settings, platform, gate, store } = await open(t)
          const notices = [],
            finished = []
          platform.backups = [
            {
              key: profileKey,
              id: "1",
              date: "2026-03-01",
              command: "restored",
            },
          ]
          const { api } = startMachine(
            t,
            restore ? backups.backupsMachine : imports.recipeImportMachine,
            restore ? backups.connect : imports.connect,
            {
              settings,
              platform,
              profileKey,
              capabilities: store.capabilities,
              initialRecipe: [{ id: "added", name: "Added" }],
              onNotify: (n) => notices.push(n),
              onSubmit: () => finished.push("import"),
              onRestored: () => finished.push("restore"),
            },
          )
          await settle()
          const reply = Promise.withResolvers()
          const write = platform.saveSettings
          platform.saveSettings = async (data) => {
            await write(data)
            if (timeout) await reply.promise
            if (warning) throw Error("directory sync failed")
          }
          if (restore) api().restore("1")
          else api().submit()
          const read = platform.loadSettings.bind(platform)
          await settle()
          if (replaced) platform.data = library("B")
          await settings.load()
          if (!timeout) {
            let failures = 2
            platform.loadSettings = async () => {
              if (failures-- > 0) throw Error("verification offline")
              await reply.promise
              return read()
            }
          }
          const result = settings.flush().catch((error) => error)
          gate.resolve()
          await settle()
          if (timeout) t.mock.timers.tick(5000)
          const error = await result
          await settle()
          assert.match(error.message, /save unconfirmed/)
          assert.equal(settings.committedSettings(error), undefined)
          assert.ok(settings.lateCommit(error))
          assert.equal(settings.isWritePending(), true)
          assert.equal(api().state, restore ? "ready" : "awaitingSave")
          assert.deepEqual(finished, [])
          assert.deepEqual(
            notices.map((n) => n.title),
            [
              restore
                ? "Backup restore unconfirmed"
                : "Recipe save still pending",
            ],
          )
          reply.resolve()
          const confirmed = await settings.lateCommit(error)
          await settle()
          assert.equal(!!confirmed, !replaced)
          assert.equal(settings.isWritePending(), false)
          assert.deepEqual(
            finished,
            replaced ? [] : [restore ? "restore" : "import"],
          )
          assert.equal(notices.length, 2)
          assert.equal(
            notices[1].tone,
            replaced || warning ? "error" : "success",
          )
          if (replaced) assert.match(notices[1].body, /not saved/)
          else if (warning) {
            assert.match(notices[1].title, /warning/)
            assert.match(notices[1].body, /directory sync failed/)
          }
          assert.equal(
            api().state,
            restore ? "ready" : replaced ? "reviewing" : "closed",
          )
          assert.equal(
            platform.data.launchOptions[0].id,
            replaced ? "B" : restore ? "A" : "added",
          )
          assert.equal(
            platform.data.profiles[profileKey].originalLaunchOptions,
            replaced ? "B" : restore ? "restored" : "A",
          )
        },
      )
    }
  }
}
