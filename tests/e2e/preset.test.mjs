import assert from "node:assert/strict"
import test from "node:test"
import { journey } from "./fixture.mjs"
import { portal } from "./launches.mjs"
import { sourceModule } from "../source-module.mjs"

const { createPresetActions } = await import(
  await sourceModule("src/teams/app-presets/actions.ts")
)
const { parsePreset, resolvePreset, isPresetSelected } = await import(
  await sourceModule("src/teams/app-presets/model.ts")
)
const catalog = {
  url: "https://example.test/store.json",
  store: {
    name: "QA",
    description: "",
    type: "github",
    github: { repository: "example/test", branch: "main" },
  },
}
const preset = parsePreset(
  {
    id: "qa",
    name: "Portal QA",
    author: "QA",
    description: "Local test",
    notes: [],
    launchOptions: [{ recipeId: "test", launchOptionId: "qa-preset" }],
  },
  "qa.json",
  catalog,
  portal,
)
const recipe = {
  name: "Portal QA",
  launchOptions: [
    {
      id: "qa-preset",
      name: "QA Portal preset",
      on: "DLO_QA_PRESET=portal %command%",
    },
  ],
}

test("Portal recovers a missing recipe without activating it for Hollow Knight", async (t) => {
  const { prepare, verify, step, settings, platform, p, importRecipe } =
    await journey(t)
  await prepare()
  const actions = createPresetActions(settings.update, {
    toProfileKey: (id) => id,
  })
  assert.equal(resolvePreset(preset, platform.data).missing.length, 1)
  const recover = () => importRecipe(recipe, { save: actions.savePresetRecipe })
  await recover()
  assert.equal(isPresetSelected(preset, platform.data), false)
  verify("corrected")
  verify("independent")
  const apply = async () => {
    const reviewed = resolvePreset(preset, platform.data)
    assert.equal(reviewed.missing.length, 0)
    await actions.applyAppPreset(preset, [], reviewed)
    await settings.load()
    assert.ok(isPresetSelected(preset, platform.data))
    verify("preset")
    verify("independent")
  }
  await apply()
  await step(() => p().toggleOption("qa-preset", false))
  assert.equal(isPresetSelected(preset, platform.data), false)
  verify("corrected")
  await apply()
  await recover()
  assert.equal(
    platform.data.launchOptions.filter((x) => x.id === "qa-preset").length,
    1,
  )
  verify("preset")
  verify("independent")
})
