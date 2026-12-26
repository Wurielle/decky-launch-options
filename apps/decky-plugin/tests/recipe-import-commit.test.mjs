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
        initialRecipe: [{ id: "local", name: "Example" }],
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
        active = mode !== "aborted"
        gate.resolve()
        await settle()
      }
      assert.equal(platform.data.launchOptions.length, 1)
      assert.equal(callbacks, active ? 1 : 0)
      if (active) assert.equal(api().state, "closed")
      if (mode === "warning") assert.match(notices[0].title, /warning/i)
      if (!active) assert.equal(notices.length, 1)
    },
  )
}
