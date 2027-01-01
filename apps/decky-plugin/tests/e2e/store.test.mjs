import assert from "node:assert/strict"
import test from "node:test"
import { settle } from "launch-options-core/testing/machine"
import { appPage } from "./advanced-page.mjs"
import { journey, resolveGame } from "./fixture.mjs"
import { hollow, portal } from "./launches.mjs"
import { click, defaultRecipeStore, storePage } from "./store-page.mjs"

const custom = {
  url: "https://fixture.test/store.json",
  store: {
    name: "Portal Lab",
    description: "Test store",
    type: "github",
    github: { repository: "fixture/portal", branch: "main" },
  },
}
const local = {
  id: "local",
  name: "Local marker",
  on: "DLO_QA_LOCAL=yes %command%",
}
const inherited = {
  id: "base",
  name: "Base",
  enableGlobally: true,
  on: "DLO_QA_BASE=yes %command%",
}
const extra = { id: "lab", name: "Lab marker", on: "DLO_QA_LAB=yes %command%" }
const recipe = { id: "portal", name: "Portal recipe", launchOptions: [extra] }
const universal = "Universal settings"
const portalOnly = "Portal settings"

async function openStore(t, settings) {
  const requests = []
  const responses = new Map([[custom.url, custom.store]])
  function publish({ store }, scope, name, recipeId, option) {
    const { repository, branch } = store.github
    const api = `https://api.github.com/repos/${repository}/contents/presets/steam`
    const raw = `https://raw.githubusercontent.com/${repository}/refs/heads/${branch}`
    for (const id of [portal, hollow, "%2A"]) {
      responses.set(
        `${api}/${id}`,
        id === scope ? [{ type: "file", name: "qa.json" }] : [],
      )
    }
    responses.set(`${raw}/presets/steam/${scope}/qa.json`, {
      id: "qa",
      name,
      description: "",
      author: "Fixture",
      launchOptions: [{ recipeId, launchOptionId: option.id }],
    })
    return raw
  }
  publish(defaultRecipeStore, "%2A", universal, "base", local)
  const raw = publish(custom, portal, portalOnly, recipe.id, extra)
  responses.set(`${raw}/recipes.json`, [recipe])
  const page = await storePage(t, settings, async (url) => {
    const [path] = url.split("?")
    requests.push(path)
    assert.ok(responses.has(path), path)
    return Response.json(responses.get(path))
  })
  return { ...page, requests }
}

function checkPreset(page, name, selected) {
  const labeled = (label) => (node) => node?.props?.["aria-label"] === label
  const row = page
    .render()
    .find(
      (node) =>
        node?.type === "Field" &&
        page.render(node).some(labeled(`Use ${name}`)),
    )
  assert.ok(row, name)
  assert.equal(
    page.render(row).some(labeled("Preset selected")),
    selected,
    name,
  )
}

async function apply(page, name, option) {
  checkPreset(page, name, false)
  click(page.render(), `Use ${name}`)
  assert.ok(page.modal().includes(option.name), "installed option in review")
  await page.approve("Apply preset")
  checkPreset(page, name, true)
}

function checkCommand(platform, appid, env) {
  assert.deepEqual(resolveGame(platform.data, appid), [["/fixture/game"], env])
}

function advanced(rows, label) {
  const button = rows.find(
    (row) => row.type === "button" && row.label === label,
  )
  assert.ok(button, label)
  assert.equal(button.disabled, false)
  return button.onClick
}

test("Hollow Knight resets the Steam command and preset selection independently", async (t) => {
  const games = await journey(t)
  const { step, settings, fields, platform, p, h } = games
  const page = await openStore(t, settings)
  const advancedTab = appPage(hollow, games)
  const applyLauncher = () =>
    step(advanced(advancedTab(), "Apply DLO command for this app"))
  await games.importRecipe({ launchOptions: [inherited, local] })
  await step(() => p().apply())
  await step(() => p().toggleOption(local.id, true))
  const control = structuredClone(platform.data.profiles[portal])
  const checkPortal = () => {
    assert.equal(fields.get(portal), "launcher")
    assert.deepEqual(platform.data.profiles[portal], control)
    checkCommand(platform, portal, {
      DLO_QA_ORIG: "portal",
      DLO_QA_BASE: "yes",
      DLO_QA_LOCAL: "yes",
    })
  }
  await applyLauncher()
  assert.equal(h().originalLaunchOptions, "")
  await step(() => h().toggleOption(inherited.id, false))
  await page.presets(hollow)
  await apply(page, universal, local)
  const selected = { base: false, local: true }
  assert.deepEqual(platform.data.profiles[hollow].state, selected)
  assert.equal(fields.get(hollow), "launcher")
  const resetSelection = "Reset launch options selection"
  const rows = advancedTab()
  advanced(rows, resetSelection)
  await step(advanced(rows, "Reset app launch options to empty value"))
  await settings.load()
  assert.equal(fields.get(hollow), "")
  assert.deepEqual(platform.data.profiles[hollow].state, selected)
  await page.presets(hollow)
  checkPreset(page, universal, true)
  checkPortal()

  await applyLauncher()
  assert.equal(fields.get(hollow), "launcher")
  checkCommand(platform, hollow, {
    DLO_QA_LOCAL: "yes",
  })
  await step(advanced(advancedTab(), resetSelection))
  assert.equal(h().pendingConfirmation.type, "resetSelection")
  assert.deepEqual(platform.data.profiles[hollow].state, selected)
  await step(h().confirm)
  await settings.load()
  assert.equal(fields.get(hollow), "launcher")
  assert.deepEqual(platform.data.profiles[hollow].state, {})
  await page.presets(hollow)
  checkPreset(page, universal, false)
  checkCommand(platform, hollow, {
    DLO_QA_BASE: "yes",
  })
  checkPortal()
})

test("Hollow Knight applies a universal preset cached on Portal after a cold offline restart", async (t) => {
  const { settings, platform, importRecipe, p, h, step } = await journey(t)
  await importRecipe({ launchOptions: [inherited, local] })
  await step(() => p().apply())
  await step(() => p().toggleOption(inherited.id, false))
  await step(() => h().apply())
  const before = structuredClone(platform.data)
  const page = await openStore(t, settings)
  await page.presets(portal)
  checkPreset(page, universal, false)
  assert.ok(page.requests.some((url) => url.endsWith("/%2A/qa.json")))
  page.requests.length = 0

  const offline = await page.restartOffline(platform)
  await page.presets(hollow)
  await apply(page, universal, local)
  await offline.load()
  await page.presets(hollow)
  checkPreset(page, universal, true)
  await page.presets(portal)
  checkPreset(page, universal, false)
  assert.deepEqual(page.requests, [])
  assert.deepEqual(platform.data.launchOptions, before.launchOptions)
  assert.deepEqual(platform.data.profiles[portal], before.profiles[portal])
  assert.deepEqual(platform.data.profiles[hollow].state, { local: true })
  checkCommand(platform, hollow, {
    DLO_QA_BASE: "yes",
    DLO_QA_LOCAL: "yes",
  })
  checkCommand(platform, portal, {
    DLO_QA_ORIG: "portal",
  })
})

test("Removing a custom store hides its presets and keeps Portal's imported option active", async (t) => {
  const { settings, platform, step, p } = await journey(t)
  await step(() => p().apply())
  const page = await openStore(t, settings)
  await page.presets(portal)
  const firstStoreRequests = [...page.requests]
  await page.stores()
  click(await page.tab("Stores"), "Add recipe store")
  const input = page
    .modal()
    .find((node) => node?.props?.["aria-label"] === "Store URL")
  input.props.onChange({ target: { value: custom.url } })
  await page.approve("Add store")
  click(await page.tab(custom.store.name), recipe.name)
  assert.ok(page.modal().includes(extra.on))
  await page.approve("Add to Launch Options")
  const installed = structuredClone(platform.data.launchOptions)
  assert.equal(installed.length, 1)
  assert.equal(installed[0].id, extra.id)
  assert.equal(installed[0].source.recipeId, recipe.id)
  assert.equal(p().localItems[0].isChecked, false)

  click(await page.presets(portal), "Refresh presets")
  await settle()
  await apply(page, portalOnly, extra)
  assert.equal(
    page.requests.filter((url) => url.endsWith("/recipes.json")).length,
    1,
  )
  await page.stores()
  page.menu(
    await page.tab("Stores"),
    `Actions for ${custom.store.name}`,
    "Delete",
  )
  page.requests.length = 0
  await settings.load()
  const remaining = await page.presets(portal)
  assert.ok(!remaining.includes(portalOnly))
  const reopened = await page.stores()
  assert.deepEqual(
    reopened.tabs.map((entry) => entry.title),
    ["Stores", defaultRecipeStore.store.name],
  )
  const presets = await page.presets(portal)
  assert.deepEqual(page.requests, [], "reopened with warm cache")
  click(presets, "Refresh presets")
  await settle()
  assert.deepEqual(
    page.requests.sort(),
    firstStoreRequests.sort(),
    "only the first store refreshes",
  )
  checkPreset(page, universal, false)
  assert.ok(!page.render().includes(portalOnly))
  assert.deepEqual(platform.data.launchOptions, installed)
  assert.deepEqual(platform.data.profiles[portal].state, { lab: true })
  assert.equal(p().localItems[0].isChecked, true)
  checkCommand(platform, portal, {
    DLO_QA_ORIG: "portal",
    DLO_QA_LAB: "yes",
  })
})
