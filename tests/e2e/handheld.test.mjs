import assert from "node:assert/strict"
import test from "node:test"
import { journey } from "./fixture.mjs"
import { portal, hollow, marker } from "./launches.mjs"

test("Portal and Hollow Knight keep independent commands through Quick Select, rename, reload and recovery", async (t) => {
  const {
    prepare,
    verify,
    step,
    settings,
    platform,
    p,
    h,
    edit,
    fields,
    sync,
    automate,
  } = await journey(t)
  await prepare()
  await step(() => p().selectValueId("qa-quality", "low"))
  const quality = edit("default", { deleteByValueId: true })
  await step(() => quality().setField("valueId", ""))
  await step(() => h().toggleOption("overlay", false))
  await step(() => quality().setField("valueId", "qa-r"))
  await step(() => quality().setField("valueId", "qa-render"))
  await step(() => quality().blurValueId())
  await step(() => p().toggleOption("skip", false))
  await step(() => p().toggleOption("overlay", false))
  const gpu = edit("gpu")
  await step(() => gpu().setPriorityInput("-10"))
  await step(() => gpu().blurPriority())
  await settings.load()
  assert.deepEqual(
    platform.data.launchOptions
      .filter((x) => x.valueId === "qa-render")
      .map((x) => x.id)
      .sort(),
    ["default", "low"],
  )
  assert.equal(platform.data.profiles[hollow].state.overlay, false)
  verify("renamed")
  verify("independent")

  await step(() => p().revert())
  await step(() => h().reset())
  assert.equal(fields.get(portal), marker)
  assert.equal(fields.get(hollow), "")
  await step(() => h().setDisableAutoManage(true))
  await step(() => automate(true))
  for (const id of [portal, hollow]) await sync.autoApplyIfEligible(id)
  assert.equal(fields.get(hollow), "")
  verify("renamed")
  await step(() => automate(false))
  await step(() => p().revert())
  assert.equal(fields.get(portal), marker)
})
