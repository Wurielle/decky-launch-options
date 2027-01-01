import assert from "node:assert/strict"
import test from "node:test"
import { settle } from "launch-options-core/testing/machine"
import { appPage } from "./advanced-page.mjs"
import { journey } from "./fixture.mjs"
import { hollow, marker, portal } from "./launches.mjs"

function toggle(rows, label) {
  const field = rows.find((row) => row.type === "toggle" && row.label === label)
  assert.ok(field, label)
  assert.equal(field.disabled, false)
  return field
}

function text(node) {
  if (typeof node === "string") return node
  return [node.children].flat().filter(Boolean).map(text).join("")
}

// The store also has a Reset button that clears the app's option selection.
function commandButtons(rows) {
  return rows.filter(
    (row) =>
      row.type === "button" && row.label !== "Reset launch options selection",
  )
}

function command(rows, action, ...lines) {
  const buttons = commandButtons(rows)
  assert.deepEqual(
    buttons.map((button) => button.children),
    [action],
  )
  const { description, disabled, onClick } = buttons[0]
  assert.equal(disabled, false)
  const displayed = action === "Apply" ? [description] : description.children
  assert.deepEqual(displayed.map(text), lines)
  return onClick
}

async function applyBoth(t) {
  const games = await journey(t)
  const p = appPage(portal, games)
  const h = appPage(hollow, games)
  await games.step(command(p(), "Apply", `Current: ${marker}`))
  await games.step(command(h(), "Apply", "Current: (empty)"))
  return { ...games, p, h }
}

test("Advanced shows the edited Portal original for Revert and an empty Hollow Knight original for Reset", async (t) => {
  const { p, h, step, settings, fields } = await applyBoth(t)
  const backups = p().find(
    (row) => row.label === "Original launch options backups",
  )
  assert.deepEqual(
    backups.children.actions.map(({ label }) => label),
    ["Show", "Delete all"],
  )
  assert.equal(toggle(p(), "Enable %command% override").checked, false)

  command(p(), "Revert", "Current: launcher", `Original: ${marker}`)
  const original = p("Local").find(
    (row) => row.label === "Original launch options",
  ).children
  assert.equal(original.type, "input")
  assert.equal(original.value, marker)
  assert.equal(original.disabled, false)
  const edited = "DLO_QA_ORIG=edited %command%"
  await step(() => original.onChange({ target: { value: edited } }))
  await settings.load()

  await step(command(p(), "Revert", "Current: launcher", `Original: ${edited}`))
  assert.equal(fields.get(portal), edited)
  await step(command(h(), "Reset", "Current: launcher", "Original: (empty)"))
  assert.equal(fields.get(hollow), "")
  command(p(), "Apply", `Current: ${edited}`)
  command(h(), "Apply", "Current: (empty)")
})

test("Advanced opt-out unlocks only Portal's Revert and can be turned off after reload", async (t) => {
  const { p, h, step, settings, automate } = await applyBoth(t)
  const optOut = (page) =>
    toggle(page(), 'Disable "Auto-manage Launch Options" for this app')
  const disabled = (page, action) =>
    commandButtons(page()).find((row) => row.children === action).disabled

  await step(() => automate(true))
  assert.equal(disabled(p, "Revert"), true)
  assert.equal(optOut(p).checked, false)
  await step(() => optOut(p).onChange(true))
  await settings.load()
  assert.equal(optOut(p).checked, true)
  assert.equal(optOut(h).checked, false)
  assert.equal(disabled(h, "Reset"), true)
  command(p(), "Revert", "Current: launcher", `Original: ${marker}`)

  await step(() => optOut(p).onChange(false))
  await settings.load()
  assert.equal(optOut(p).checked, false)
  assert.equal(disabled(p, "Revert"), true)
  assert.equal(disabled(h, "Reset"), true)
})

test("Advanced confirms only this app's selection reset and permits retry after a refused save", async (t) => {
  const notes = []
  const games = await journey(t, (n) => notes.push(n))
  const { p, h, step, platform, fields } = games
  await games.importRecipe()
  await step(p().apply)
  await step(() => p().toggleOption("skip", true))
  await step(() => h().toggleOption("skip", true))
  await step(() => p().selectTab("__advanced"))
  notes.length = 0
  let pending
  const page = appPage(portal, games, undefined, (api, dialog) => {
    pending = dialog && { api, dialog }
  })
  const before = structuredClone(platform.data)
  assert.equal(before.profiles[portal].state.skip, true)
  const open = async () => {
    const button = page().at(-1)
    assert.equal(button.label, "Reset launch options selection")
    assert.equal(button.disabled, false)
    button.onClick()
    await settle()
    page()
    assert.deepEqual(pending.dialog, {
      title: "Reset launch options selection",
      description:
        "Do you want to reset the launch options selection for this app?",
      okText: "Reset",
      cancelFirst: true,
    })
    assert.deepEqual(platform.data, before)
    return pending.api
  }
  const stale = await open()
  await step(stale.cancel)
  assert.equal(p().pendingConfirmation, null)
  const save = platform.saveSettings.bind(platform)
  platform.saveSettings = async () => {
    throw Error("Permission denied")
  }
  const failed = await open()
  await step(stale.confirm)
  assert.equal(p().pendingConfirmation.type, "resetSelection")
  await assert.rejects(step(failed.confirm), /Permission denied/)
  await settle()
  assert.equal(p().pendingConfirmation, null)
  assert.deepEqual(platform.data, before)
  assert.deepEqual(
    notes.map((n) => n.title),
    ["Failed to save launch options"],
  )
  platform.saveSettings = t.mock.fn(save)
  const retry = await open()
  await step(() => {
    retry.confirm()
    retry.confirm()
  })
  assert.equal(platform.saveSettings.mock.callCount(), 1)
  const after = structuredClone(before)
  after.profiles[portal].state = {}
  assert.deepEqual(platform.data, after)
  assert.equal(fields.get(portal), "launcher")
  assert.equal(p().originalLaunchOptions, marker)
  assert.equal(p().activeTab, "__advanced")
})
