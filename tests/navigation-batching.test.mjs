import assert from "node:assert/strict"
import test from "node:test"
import {
  appLaunchOptionsMachine,
  connectAppLaunchOptions,
  connectMasterDetail,
  masterDetailMachine,
} from "../src/core/machines/index.ts"
import { appId, setup } from "./core-fixture.mjs"
import { settle, startMachine } from "./machine-fixture.mjs"

// React's Zag binding computes each updater against the last committed
// value. Ordinary writes can share one commit with a completed save.
function batched(t, machine, connect, props) {
  const queue = []
  const { api } = startMachine(
    t,
    {
      ...machine,
      context(params) {
        return machine.context({
          ...params,
          bindable(config) {
            const field = params.bindable(config)
            if (config().sync) return field
            return {
              ...field,
              set(value) {
                const next =
                  typeof value === "function" ? value(field.get()) : value
                queue.push(() => field.set(next))
              },
            }
          },
        })
      },
    },
    connect,
    props,
  )
  return {
    api,
    async render() {
      await settle()
      for (const apply of queue.splice(0)) apply()
      return api()
    },
  }
}

for (const collection of ["launchOptions", "environmentVariableMerges"]) {
  test(`${collection} cannot select an optimistic page removed in the same batch`, async (t) => {
    const { platform, settings } = setup(t)
    platform.data[collection] = [{ id: "a", name: "Original" }]
    await settings.load()
    const { api, render } = batched(
      t,
      masterDetailMachine,
      connectMasterDetail,
      {
        settings,
        collection,
      },
    )
    const gate = Promise.withResolvers()
    platform.saveSettings = () => gate.promise
    const draft = { id: "b", name: "Pending" }
    if (collection === "launchOptions")
      settings.actions.createLaunchOption(draft)
    else settings.actions.createEnvironmentVariableMerge(draft)
    await render()
    api().select("a")
    assert.equal((await render()).selectedId, "a")
    api().select("b")
    gate.reject(Error("add failed"))
    const next = await render()
    assert.deepEqual(
      next.items.map(({ id }) => id),
      ["a"],
    )
    assert.equal(next.selectedId, "new")
  })
}

test("the renamed group stays active when the optimistic write and save share one commit", async (t) => {
  const fixture = setup(t)
  fixture.platform.data.launchOptions = [
    { id: "a", name: "Option", group: "G" },
  ]
  await fixture.settings.load()
  const { api, render } = batched(
    t,
    appLaunchOptionsMachine,
    connectAppLaunchOptions,
    {
      ...fixture,
      appId,
    },
  )
  await render()
  api().selectTab("G")
  assert.equal((await render()).activeTab, "G")
  api().renameGroup("G", "global")
  const dialog = await render()
  dialog.confirm()
  const next = await render()
  assert.deepEqual(next.groups, ["global"])
  assert.equal(next.activeTab, next.groupTabId("global"))
})
