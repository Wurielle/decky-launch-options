import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { appPage } from "./advanced-page.mjs"
import { journey, resolveGame } from "./fixture.mjs"
import { hollow, portal } from "./launches.mjs"

const original = { DLO_QA_ORIG: "portal" }
const game = ["/fixture/game"]

async function openAdvanced(t, saved) {
  const fixture = await journey(t)
  const { p, h, platform, settings, step } = fixture
  await step(() => p().selectTab("__advanced"))
  await step(() => p().apply())
  await step(() => h().apply())
  // Reopen with fresh machines and caches, carrying over only persisted data.
  if (saved) {
    platform.data = structuredClone(saved)
    await settings.load()
  }
  assert.equal(p().activeTab, "__advanced")
  assert.equal(p().currentCommand, "launcher")
  const render = appPage(portal, fixture)
  const toggle = () =>
    render().find((row) => row.label === "Enable %command% override")
  const controls = () =>
    render().find((row) => row.label === "Override command")?.children.children
  const ui = {
    toggle,
    controls,
    enable: (value) => step(() => toggle().onChange(value)),
    type: (value) => step(() => controls()[0].onChange({ target: { value } })),
    browse: () => {
      const button = controls()[1]
      assert.equal(button.children, "Browse")
      assert.equal(button.disabled, false)
      return step(button.onClick)
    },
  }
  return { ...fixture, ui }
}

test("Advanced preserves a per-game override across Browse, reopen, disable and clear", async (t) => {
  let { p, h, step, platform, ui } = await openAdvanced(t)
  await step(() => h().setOriginalLaunchOptions("DLO_QA_ORIG=hollow %command%"))
  const control = structuredClone(platform.data.profiles[hollow])
  const manual = '"/fixture/Other Game" --level "First Room"'
  const manualArgs = ["/fixture/Other Game", "--level", "First Room"]
  const selected = "/fixture/Picked Game"
  const check = (enabled, command, args) => {
    assert.equal(p().state, "ready")
    assert.equal(p().activeTab, "__advanced")
    assert.equal(ui.toggle().checked, enabled)
    if (enabled) assert.equal(ui.controls()[0].value, command)
    else assert.equal(ui.controls(), undefined)
    assert.equal(p().overrideCommand, command)
    assert.deepEqual(resolveGame(platform.data, portal), [args, original])
    assert.equal(h().overrideCommandEnabled, false)
    assert.equal(h().overrideCommand, "")
    assert.deepEqual(platform.data.profiles[hollow], control)
    assert.deepEqual(resolveGame(platform.data, hollow), [
      game,
      { DLO_QA_ORIG: "hollow" },
    ])
  }
  const reopen = async () => {
    ;({ p, h, step, platform, ui } = await openAdvanced(t, platform.data))
  }

  await ui.enable(true)
  check(true, "", game)
  await ui.type(manual)
  await reopen()
  check(true, manual, manualArgs)

  const picks = [null, selected]
  platform.pickFile = async () => picks.shift()
  platform.formatExecutablePath = (path) => `'${path}'`
  assert.equal(p().canBrowseOverride, true)
  await ui.browse()
  assert.equal(picks.length, 1)
  check(true, manual, manualArgs)
  await ui.browse()
  await reopen()
  check(true, `'${selected}'`, [selected])

  await ui.enable(false)
  await reopen()
  check(false, `'${selected}'`, game)
  await ui.enable(true)
  check(true, `'${selected}'`, [selected])
  await ui.type("")
  check(true, "", game)
  await ui.enable(false)
  await reopen()
  check(false, "", game)
})

test("Advanced replaces the game with a guarded local executable and preserves its arguments", async (t) => {
  const { ui, platform } = await openAdvanced(t)
  const cwd = mkdtempSync(join(tmpdir(), "dlo-override-"))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const script = "launch marker.cjs"
  writeFileSync(
    join(cwd, script),
    "console.log(JSON.stringify([process.env.DLO_QA_ORIG, ...process.argv.slice(2)]))",
  )
  const executable = process.execPath.replaceAll("'", `'"'"'`)
  await ui.enable(true)
  await ui.type(`'${executable}' "${script}" --level "First Room"`)

  const [[file, ...args], env] = resolveGame(platform.data, portal)
  assert.equal(file, process.execPath)
  assert.deepEqual(args, [script, "--level", "First Room"])
  assert.deepEqual(env, original)
  const result = spawnSync(file, args, {
    cwd,
    env,
    shell: false,
    encoding: "utf8",
    timeout: 10000,
  })
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), [
    "portal",
    "--level",
    "First Room",
  ])
})
