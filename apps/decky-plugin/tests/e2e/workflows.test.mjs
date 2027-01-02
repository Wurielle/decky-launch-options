import assert from "node:assert/strict"
import test from "node:test"
import {
  connect as mergeEditor,
  envVarMergeEditorMachine,
} from "launch-options-core/machines/env-var-merge-editor"
import { settle, startMachine } from "launch-options-core/testing/machine"
import { appPage, compileView } from "./advanced-page.mjs"
import { journey, resolveGame } from "./fixture.mjs"
import { portal, hollow, marker } from "./launches.mjs"

test("Decky visits hide Inactive during automatic Apply and offer retry only on the failed game", async (t) => {
  const games = await journey(t)
  const { automate, fields, platform, sync, step } = games
  const failures = []
  const modules = {
    react: { useEffect: (mount) => t.after(mount()) },
    "@decky/api": { toaster: { toast: (note) => failures.push(note.title) } },
    "@decky/ui": { useParams: () => ({}) },
  }
  const patch = {}
  compileView("../../components/apply-launch-options.tsx")(
    patch,
    (key) => modules[key],
  )
  const visit = (appid) =>
    patch.ApplyLaunchOptions({
      appid: Number(appid),
      services: {
        sync,
        lifecycle: { active: true },
        platform: { observeInfo: (notify) => notify({}) },
      },
    })
  const warning = (id) => appPage(id, games)("Local").find((row) => row.message)
  const gate = Promise.withResolvers()
  const save = platform.saveBackup
  platform.saveBackup = () => gate.promise
  automate(true)
  visit(portal)
  visit(hollow)
  await settle()
  assert.equal(fields.get(portal), marker)
  assert.equal(warning(portal), undefined)
  assert.equal(fields.get(hollow), "launcher")
  assert.equal(warning(hollow), undefined)
  gate.reject(new Error("Backup unavailable"))
  await settle()
  assert.deepEqual(failures, ["Failed to apply DLO command"])
  assert.equal(fields.get(portal), marker)
  const row = warning(portal)
  const [title, body, controls] = row.type(row).children
  assert.equal(title.children.children, "Inactive")
  assert.equal(
    body.children,
    "The DLO command is missing from this app's launch options.",
  )
  const button = controls.children.children
  assert.equal(button.children, "Apply DLO command")
  assert.equal(button.disabled, false)
  platform.saveBackup = save
  await step(button.onClick)
  assert.equal(fields.get(portal), "launcher")
  assert.equal(warning(portal), undefined)
})

test("a reviewed global toggle update keeps Portal opted out and Hollow Knight on the global default", async (t) => {
  const { setupGames, reviewRecipe, step, settings, platform, p, h, verify } =
    await journey(t)
  await setupGames()
  const before = structuredClone(platform.data)
  const update = {
    id: "30",
    name: "QA 30",
    group: "QA Handheld",
    on: "DLO_QA_30=on_v2 %command%",
    off: "DLO_QA_30=off_v2 %command%",
  }
  const open = () => {
    const review = reviewRecipe({ launchOptions: [update] })
    const [option] = review().launchOptions
    assert.equal(option.enableGlobally, true)
    assert.equal(option.on, update.on)
    assert.equal(option.off, update.off)
    return review
  }
  const cancelled = open()
  await step(() => cancelled().cancel())
  assert.equal(cancelled().state, "closed")
  await settings.load()
  assert.deepEqual(platform.data, before)
  verify("setup")
  verify("control")

  const games = [
    [portal, p, false, "off_v2"],
    [hollow, h, true, "on_v2"],
  ].map(([id, page, checked, value]) => {
    const [args, env] = resolveGame(before, id)
    return { id, page, checked, expected: [args, { ...env, DLO_QA_30: value }] }
  })
  for (let i = 0; i < 2; i++) {
    const review = open()
    await step(() => review().submit())
    assert.equal(review().state, "closed")
    await settings.load()
    assert.deepEqual(platform.data.profiles, before.profiles)
    assert.equal(
      platform.data.launchOptions.length,
      before.launchOptions.length,
    )
    const matches = platform.data.launchOptions.filter(
      (item) => item.id === "30",
    )
    assert.equal(matches.length, 1)
    assert.equal(matches[0].enableGlobally, true)
    for (const { id, page, checked, expected } of games) {
      const rows = page().groupedItems[update.group].global
      assert.deepEqual(
        rows.map((row) => row.launchOption.id),
        ["30"],
      )
      assert.equal(rows[0].isChecked, checked)
      assert.deepEqual(resolveGame(platform.data, id), expected)
    }
  }
})

test("changing Quality fallback preserves a local choice until that value is deleted", async (t) => {
  const { importRecipe, step, settings, platform, p, h, edit } =
    await journey(t)
  await importRecipe({
    launchOptions: [
      // Import prepends each value. Default stays first even after removing Low.
      ...["low", "high", "default"].map((id) => ({
        id,
        name: "Quality",
        valueId: "quality",
        valueName: id,
        fallbackValue: id === "default",
        on: `DLO_QA_QUALITY=${id} %command%`,
      })),
      { id: "skip", name: "Skip intro", on: "%command% -novid" },
    ],
  })
  await step(() => p().toggleOption("skip", true))
  await step(() => p().selectValueId("quality", "low"))
  const quality = edit("low", { deleteByValueId: true })
  const check = async (portalValue, hollowValue) => {
    await settings.load()
    // Hollow Knight should continue inheriting future defaults.
    assert.deepEqual(platform.data.profiles[hollow]?.state ?? {}, {})
    for (const [id, page, value] of [
      [portal, p, portalValue],
      [hollow, h, hollowValue],
    ]) {
      const picker = page().localItems.find(
        (row) => row.launchOption.valueId === "quality",
      )
      assert.equal(picker.selectedId, value)
      assert.deepEqual(resolveGame(platform.data, id), [
        id === portal ? ["/fixture/game", "-novid"] : ["/fixture/game"],
        { DLO_QA_QUALITY: value },
      ])
    }
  }
  await check("low", "default")
  await step(() => quality().setFallback("high", true))
  await check("low", "high")
  assert.deepEqual(platform.data.profiles[portal].state, {
    skip: true,
    low: true,
  })
  await step(() => quality().requestDeleteValue("low"))
  assert.equal(quality().pendingConfirmation.type, "deleteValue")
  await step(() => quality().cancel())
  assert.equal(quality().pendingConfirmation, null)
  await check("low", "high")
  await step(() => quality().requestDeleteValue("low"))
  await step(() => quality().confirm())
  await check("high", "high")
  assert.deepEqual(platform.data.profiles[portal].state, { skip: true })
  assert.deepEqual(
    platform.data.launchOptions
      .filter((item) => item.valueId === "quality")
      .map((item) => [item.id, item.fallbackValue]),
    [
      ["default", false],
      ["high", true],
    ],
  )
})

test("deleting the last MangoHud merge lets priority win until a merge-only import restores it", async (t) => {
  const { importRecipe, step, settings, platform, p, h, edit } =
    await journey(t)
  const rule = {
    id: "mangohud-config",
    name: "MANGOHUD_CONFIG",
    delimiter: ",",
  }
  await importRecipe({
    launchOptions: [
      { id: "cpu", name: "CPU", on: "MANGOHUD_CONFIG=cpu_temp %command%" },
      {
        id: "gpu",
        name: "GPU",
        on: "MANGOHUD_CONFIG=gpu_temp %command%",
        priority: 10,
      },
    ],
    environmentVariableMerges: [rule],
  })
  await step(() => p().toggleOption("cpu", true))
  await step(() => p().toggleOption("gpu", true))
  await step(() => h().toggleOption("cpu", true))
  const check = async (rules, gpuPriority, portalConfig) => {
    await settings.load()
    assert.deepEqual(platform.data.environmentVariableMerges, rules)
    assert.equal(
      platform.data.launchOptions.find((item) => item.id === "gpu").priority,
      gpuPriority,
    )
    assert.deepEqual(platform.data.profiles[portal].state, {
      cpu: true,
      gpu: true,
    })
    assert.deepEqual(platform.data.profiles[hollow].state, { cpu: true })
    for (const [id, page, config] of [
      [portal, p, portalConfig],
      [hollow, h, "cpu_temp"],
    ]) {
      const gpu = page().localItems.find((row) => row.launchOption.id === "gpu")
      assert.equal(gpu.isChecked, id === portal)
      assert.deepEqual(resolveGame(platform.data, id), [
        ["/fixture/game"],
        { MANGOHUD_CONFIG: config },
      ])
    }
  }
  const { api: merge } = startMachine(
    t,
    envVarMergeEditorMachine,
    mergeEditor,
    {
      settings,
      mode: "edit",
      id: rule.id,
    },
  )
  await step(() => merge().requestDelete())
  assert.equal(merge().pendingConfirmation.id, rule.id)
  await step(() => merge().cancel())
  assert.equal(merge().pendingConfirmation, null)
  await check([rule], 10, "cpu_temp,gpu_temp")
  await step(() => merge().requestDelete())
  await step(() => merge().confirm())
  await check([], 10, "gpu_temp")
  const gpu = edit("gpu")
  await step(() => gpu().setPriorityInput("-10"))
  await step(() => gpu().blurPriority())
  await check([], -10, "cpu_temp")
  await importRecipe({ environmentVariableMerges: [rule] })
  await check([rule], -10, "gpu_temp,cpu_temp")
})
