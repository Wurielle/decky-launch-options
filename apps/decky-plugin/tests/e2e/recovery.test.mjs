import assert from "node:assert/strict"
import test from "node:test"
import { journey, resolveGame } from "./fixture.mjs"
import { portal, hollow } from "./launches.mjs"
import { settle } from "launch-options-core/testing/machine"

for (const method of ["edit", "import"]) {
  test(
    "An opted-out value cannot disable another dropdown after detach and " +
      method,
    async (t) => {
      const { importRecipe, settings, platform, edit, step } = await journey(t)
      const value = {
        id: "30",
        name: "QA 30",
        valueId: "power",
        enableGlobally: true,
        on: "DLO_QA_30=enabled %command%",
      }
      await importRecipe({
        launchOptions: [
          {
            id: "main",
            name: "QA Power",
            valueId: "power",
            on: "DLO_QA_POWER=main %command%",
          },
          value,
          {
            id: "60",
            name: "QA FPS",
            valueId: "fps",
            enableGlobally: true,
            on: "DLO_QA_RATE=60 %command%",
          },
          {
            id: "90",
            name: "QA FPS",
            valueId: "fps",
            on: "DLO_QA_RATE=90 %command%",
          },
        ],
      })
      const { actions } = settings
      for (const id of [portal, hollow])
        actions.setAppLaunchOptionState(id, "30", false)
      actions.setAppLaunchOptionState(hollow, "90", true)
      await settings.flush()
      const child = edit("30", { commonOnly: false, syncCommonFields: false })
      for (const valueId of ["", "fps"]) {
        if (method === "edit")
          await step(() => {
            child().setField("valueId", valueId)
            child().blurValueId()
          })
        else
          await importRecipe({
            launchOptions: [
              { id: "30", name: value.name, on: value.on, valueId },
            ],
          })
        await settings.load()
        assert.equal(
          platform.data.launchOptions.find((x) => x.id === "30").valueId,
          valueId,
        )
        for (const [id, rate] of [
          [portal, "60"],
          [hollow, "90"],
        ]) {
          assert.deepEqual(resolveGame(platform.data, id), [
            ["/fixture/game"],
            { DLO_QA_RATE: rate },
          ])
        }
      }
    },
  )
}

test("A disk restore observed during a rejected save survives recovery and the next game edit", async (t) => {
  const { settings, platform, setupGames, verify, step, h } = await journey(t)
  await setupGames()
  const save = platform.saveSettings.bind(platform)
  const gate = Promise.withResolvers()
  platform.saveSettings = async (data) => {
    platform.saveSettings = save
    await gate.promise
    await save(data)
    const read = platform.loadSettings.bind(platform)
    platform.loadSettings = async () => {
      platform.loadSettings = read
      throw Error("offline")
    }
    throw Error("verification failed")
  }
  settings.actions.setAppOriginalLaunchOptions(portal, "--stale")
  const failure = assert.rejects(settings.flush(), /unconfirmed/)
  await settle()
  platform.data.profiles[portal].originalLaunchOptions =
    "DLO_QA_ORIG=restored %command%"
  await settings.load()
  gate.resolve()
  await failure
  await settings.whenWriteSettled()
  await step(() => h().toggleOption("overlay", false))
  await settings.load()
  const [args, env] = resolveGame(platform.data, portal)
  assert.deepEqual(args, ["/fixture/game", "-novid"])
  assert.equal(env.DLO_QA_ORIG, "restored")
  assert.equal(env.DLO_QA_RATE, "60")
  verify("control")
})
