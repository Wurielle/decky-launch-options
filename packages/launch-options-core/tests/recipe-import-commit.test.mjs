import assert from "node:assert/strict"
import test from "node:test"
import { setup } from "launch-options-core/testing/core"
import { launchOptionFactory } from "launch-options-core/shared"
import { startMachine, settle } from "launch-options-core/testing/machine"
import {
  recipeImportMachine,
  connect,
} from "launch-options-core/machines/recipe-import"

for (const mode of ["warning", "late", "aborted"]) {
  test(
    "custom recipe persistence handles " + mode + " without a duplicate save",
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] })
      const { settings, platform } = setup(t)
      await settings.load()
      let active = true
      let callbacks = 0
      const notices = []
      const gate = Promise.withResolvers()
      platform.saveSettings = async (data) => {
        if (mode !== "warning") await gate.promise
        platform.data = structuredClone(data)
        if (mode === "warning") throw Error("durability failed")
      }
      const { api } = startMachine(t, recipeImportMachine, connect, {
        settings,
        initialRecipe: { launchOptions: [{ id: "local", name: "Example" }] },
        inlineResult: true,
        isActive: () => active,
        onSubmit: () => callbacks++,
        onNotify: (notice) => notices.push(notice),
        save: async (items) => {
          await settings.update((draft) => {
            draft.launchOptions.push(...items.map(launchOptionFactory))
          })
        },
      })
      api().submit()
      await settle()
      if (mode !== "warning") {
        t.mock.timers.tick(5000)
        await settle()
        assert.equal(api().canSubmit, false)
        assert.deepEqual(
          notices.map((notice) => notice.tone),
          ["info"],
        )
        active = mode !== "aborted"
        gate.resolve()
        await settle()
      }
      assert.equal(platform.data.launchOptions.length, 1)
      assert.equal(callbacks, active ? 1 : 0)
      if (active) assert.equal(api().state, "closed")
      if (mode === "warning") {
        assert.equal(notices.length, 1)
        assert.equal(notices[0].title, "Recipe import warning")
        assert.match(notices[0].body, /durability failed/)
      } else {
        assert.deepEqual(
          notices.slice(1),
          active
            ? [
                {
                  tone: "success",
                  title: "Recipe imported",
                  body: "The recipe has been imported.",
                },
              ]
            : [],
        )
      }
    },
  )
}

test("inline errors keep the review open and only a successful retry notifies", async (t) => {
  const { settings } = setup(t)
  await settings.load()
  const notices = []
  let attempts = 0
  const { api } = startMachine(t, recipeImportMachine, connect, {
    settings,
    initialRecipe: { launchOptions: [{ name: "Example" }] },
    inlineResult: true,
    onNotify: (notice) => notices.push(notice),
    save: async () => {
      if (++attempts === 1) throw Error("offline")
    },
  })
  api().submit()
  await settle()
  assert.equal(api().state, "reviewing")
  assert.equal(api().error, "offline")
  assert.deepEqual(notices, [])
  api().submit()
  await settle()
  assert.equal(api().state, "closed")
  assert.deepEqual(notices, [
    {
      tone: "success",
      title: "Recipe imported",
      body: "The recipe has been imported.",
    },
  ])
})

test("a review deactivated before its queued save result cannot notify or close its host", async (t) => {
  const { settings } = setup(t)
  await settings.load()
  const gate = Promise.withResolvers()
  let active = true
  const events = []
  const { api } = startMachine(t, recipeImportMachine, connect, {
    settings,
    initialRecipe: { launchOptions: [{ name: "Example" }] },
    isActive: () => active,
    save: () => gate.promise,
    onSubmit: () => events.push("submitted"),
    onNotify: (notice) => events.push(notice),
  })
  api().submit()
  await settle()
  gate.resolve()
  // The promise continuation queues IMPORTED for the next microtask.
  await gate.promise
  active = false
  await settle()
  assert.deepEqual(events, [])
})
