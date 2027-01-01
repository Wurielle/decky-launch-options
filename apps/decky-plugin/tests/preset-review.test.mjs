import assert from "node:assert/strict"
import { test } from "node:test"
import { setup } from "launch-options-core/testing/core"
import { sourceModule } from "./source-module.mjs"
import { settle } from "launch-options-core/testing/machine"
import {
  fixture,
  dialog,
  nodes,
  button,
  click,
} from "./recipe-review-fixture.mjs"

test("preset recovery displays the existing recipe review and waits for its persisted import", async () => {
  let release
  let writes = 0
  const operation = dialog.importRecipe(
    {
      name: "Renderer",
      launchOptions: [{ id: "install", on: "setup && %command%" }],
    },
    {
      save: () => {
        writes++
        return new Promise((resolve) => {
          release = resolve
        })
      },
    },
  )
  let outcome = "pending"
  Promise.resolve(operation).then((value) => {
    outcome = value
  })
  const tree = nodes(fixture.modals[0].element)
  assert.ok(tree.includes("setup && %command%"))
  assert.equal(writes, 0)
  button(tree, "Add to Launch Options").props.onClick()
  await settle()
  assert.equal(writes, 1)
  await Promise.resolve()
  assert.equal(outcome, "pending")
  assert.deepEqual(fixture.notifications, [])
  assert.equal(fixture.modals[0].closed, false)
  release()
  assert.equal(await operation, true)
  assert.equal(
    fixture.notifications[0].body,
    "Renderer recipe has been imported.",
  )
  assert.equal(fixture.modals[0].closed, true)
  assert.deepEqual(
    fixture.notifications.map((n) => n.title),
    ["Recipe imported"],
  )
})

test("aborting preset review closes shortcut confirmations and captured stale callbacks cannot save", async () => {
  let writes = 0
  const controller = new AbortController()
  const operation = dialog.importRecipe(
    {
      name: "Recipe",
      launchOptions: [{ id: "install", on: "setup && %command%" }],
    },
    {
      signal: controller.signal,
      save: async () => {
        writes++
      },
    },
  )
  const tree = nodes(fixture.modals[0].element)
  const shortcut = button(tree, "Add all without review").props.onClick
  const reviewed = button(tree, "Add to Launch Options").props.onClick
  const guardedSave = fixture.modals[0].element.props.children.props.save
  shortcut()
  shortcut()
  await settle()
  nodes(fixture.modals[0].element)
  const confirmations = fixture.modals.slice(1)
  assert.equal(confirmations.length, 1, "double click opens one confirmation")
  const staleOKs = confirmations.map((modal) => modal.element.props.onOK)
  controller.abort()
  assert.equal(await operation, false)
  assert.equal(fixture.modals[0].closed, true)
  for (const confirmation of confirmations)
    assert.equal(
      confirmation.closed,
      true,
      "nested confirmation must close on abort",
    )
  for (const onOK of staleOKs) {
    onOK()
    onOK()
  }
  await guardedSave([], [])
  reviewed()
  shortcut()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(fixture.notifications, [])
  assert.equal(writes, 0, "no stale callback may reach the save boundary")
  assert.equal(
    fixture.modals.length,
    2,
    "stale shortcut must not open another modal",
  )
})

test("cancelled shortcut callbacks stay inert and completed reviews save exactly once", async () => {
  let writes = 0,
    release
  const operation = dialog.importRecipe(
    {
      name: "Recipe",
      launchOptions: [{ id: "install", on: "setup && %command%" }],
    },
    {
      save: () => {
        writes++
        return new Promise((resolve) => {
          release = resolve
        })
      },
    },
  )
  const tree = nodes(fixture.modals[0].element)
  await click(tree, "Add all without review")
  const cancelled = fixture.modals[1].element.props
  cancelled.onCancel()
  cancelled.onOK()
  assert.equal(writes, 0)
  await settle()
  await click(nodes(fixture.modals[0].element), "Add all without review")
  const accepted = fixture.modals[2].element.props
  accepted.onOK()
  accepted.onOK()
  button(tree, "Add to Launch Options").props.onClick()
  await settle()
  assert.equal(writes, 1)
  release()
  assert.equal(await operation, true)
  accepted.onOK()
  button(tree, "Add to Launch Options").props.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(writes, 1)
})

test("base review cancellation closes nested confirmation and late acceptance cannot import", async () => {
  let writes = 0
  const operation = dialog.importRecipe(
    { name: "Recipe", launchOptions: [{ id: "install" }] },
    {
      save: async () => {
        writes++
      },
    },
  )
  const tree = nodes(fixture.modals[0].element)
  const parent = await click(tree, "Add all without review")
  const nested = fixture.modals[1]
  parent.find((node) => node?.type === "ModalRoot").props.onCancel()
  assert.equal(await operation, false)
  assert.equal(nested.closed, true)
  nested.element.props.onOK()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(writes, 0)
})

test("preset review shows a persistence error and retries the scoped import", async () => {
  let attempts = 0
  const operation = dialog.importRecipe(
    { name: "Recovery", launchOptions: [{ id: "renderer", on: "--renderer" }] },
    {
      save: async (options) => {
        assert.equal(options[0].id, "renderer")
        if (++attempts === 1) throw new Error("Cannot persist preset")
      },
    },
  )
  const modal = fixture.modals[0]
  const retry = await click(nodes(modal.element), "Add to Launch Options")
  assert.equal(modal.closed, false)
  assert.ok(retry.includes("Cannot persist preset"))
  assert.deepEqual(fixture.notifications, [])
  await click(retry, "Add to Launch Options")
  assert.equal(await operation, true)
  assert.equal(attempts, 2)
  assert.equal(modal.closed, true)
  assert.deepEqual(fixture.writes, [])
  assert.deepEqual(fixture.notifications, [
    {
      title: "Recipe imported",
      body: "Recovery recipe has been imported.",
      duration: 5000,
      critical: false,
    },
  ])
})

const { createPresetActions } = await import(
  await sourceModule("src/teams/app-presets/actions.ts")
)

for (const mode of ["warning", "late", "late warning", "aborted"]) {
  test(
    "mounted preset review reports " + mode + " persistence only once",
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] })
      const { settings, platform, store } = setup(t)
      await settings.load()
      fixture.service = settings
      const gate = Promise.withResolvers()
      let writes = 0
      platform.saveSettings = async (data) => {
        writes++
        if (mode !== "warning") await gate.promise
        platform.data = structuredClone(data)
        if (mode.endsWith("warning")) throw Error("durability failed")
      }
      const controller = new AbortController()
      const result = dialog.importRecipe(
        {
          name: "Recovery",
          launchOptions: [{ id: "renderer", on: "--renderer" }],
        },
        {
          signal: controller.signal,
          save: createPresetActions(settings.update, store).savePresetRecipe,
        },
      )
      const modal = fixture.modals[0]
      const submit = "Add to Launch Options"
      await click(nodes(modal.element), submit)
      if (mode !== "warning") {
        t.mock.timers.tick(5000)
        await settle()
        assert.equal(modal.closed, false)
        assert.ok(button(nodes(modal.element), submit).props.disabled)
        assert.equal(
          fixture.notifications[0]?.title,
          "Recipe save still pending",
        )
        if (mode === "aborted") controller.abort()
        gate.resolve()
        await settle()
      }
      assert.equal(await result, mode !== "aborted")
      assert.equal(writes, 1)
      assert.equal(modal.closed, true)
      assert.deepEqual(
        fixture.notifications.map((n) => n.title),
        [
          mode === "warning"
            ? "Recipe import warning"
            : "Recipe save still pending",
          ...(mode === "late" ? ["Recipe imported"] : []),
          ...(mode === "late warning" ? ["Recipe import warning"] : []),
        ],
      )
    },
  )
}
