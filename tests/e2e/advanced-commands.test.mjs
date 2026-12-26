import assert from "node:assert/strict"
import test from "node:test"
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
