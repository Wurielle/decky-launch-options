import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { setup } from "launch-options-core/testing/core"
import { startMachine, settle } from "launch-options-core/testing/machine"
import {
  appLaunchOptionsMachine,
  connect as app,
} from "launch-options-core/machines/app-launch-options"
import {
  launchOptionEditorMachine,
  connect as editor,
} from "launch-options-core/machines/launch-option-editor"
import {
  recipeImportMachine,
  connect as review,
} from "launch-options-core/machines/recipe-import"
import {
  backupsMachine,
  connect as backups,
} from "launch-options-core/machines/backups"
import { createLaunchOptionsSyncService } from "launch-options-core/launch-options-sync-service"
import { portal, hollow, marker, checkLaunch, stages } from "./launches.mjs"
import handheld from "./handheld.json" with { type: "json" }

// Use the same serialized library as the launcher. Resolve only, never execute.
export function resolveGame(data, id, executable = "/fixture/game") {
  const result = spawnSync(
    process.env.PYTHON || "python3",
    [
      "-B",
      "-c",
      `
import json, sys, run
# Decky builds POSIX commands even when the test host is Windows.
run.WINDOWS = False
settings, appid, executable = json.load(sys.stdin)
sys.argv = ["run.py", executable]
print(json.dumps(run.get_final_args_details(settings, appid)))
`,
    ],
    {
      cwd: new URL("../../../../", import.meta.url),
      input: JSON.stringify([data, id, executable]),
      encoding: "utf8",
      timeout: 10000,
    },
  )
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

export async function journey(
  t,
  onNotify = (message) => assert.notEqual(message.tone, "error", message.body),
) {
  const fixture = setup(t)
  const { platform, settings, preferences, store } = fixture
  const automate = (enabled) =>
    preferences.setState((state) => {
      state.autoManageByScope.games = enabled
    })
  automate(false)
  const fields = new Map([
    [portal, marker],
    [hollow, ""],
  ])
  const subscriptions = new Map()
  const snapshot = (id) => ({
    ...store.snapshot(),
    appId: id,
    profileKey: id,
    currentCommand: fields.get(id),
    status: fields.get(id) === "launcher" ? "managed" : "unmanaged",
    isExactManagedCommand: fields.get(id) === "launcher",
  })
  store.toProfileKey = (id) => id
  store.subscribeApp = (id, notify) => {
    assert.ok(fields.has(id))
    if (!subscriptions.has(id)) subscriptions.set(id, new Set())
    const listeners = subscriptions.get(id)
    listeners.add(notify)
    notify(snapshot(id))
    return () => listeners.delete(notify)
  }
  store.writeAppCommand = async (id, value) => {
    assert.ok(fields.has(id))
    fields.set(id, value)
    for (const notify of [...subscriptions.get(id)]) notify(snapshot(id))
  }
  const sync = createLaunchOptionsSyncService(store, settings, preferences)
  await settings.load()
  const step = async (fn) => {
    fn()
    await settle()
    await settings.flush()
    await settle()
  }
  const page = (id) =>
    startMachine(t, appLaunchOptionsMachine, app, {
      ...fixture,
      sync,
      appId: id,
      onNotify,
    }).api
  const p = page(portal),
    h = page(hollow)
  await settle()
  const edit = (id, props = {}) =>
    startMachine(t, launchOptionEditorMachine, editor, {
      settings,
      mode: "edit",
      launchOptionId: id,
      onNotify,
      ...props,
    }).api
  const reviewRecipe = (data, props = {}) => {
    const { api } = startMachine(t, recipeImportMachine, review, {
      settings,
      initialRecipe: data,
      onNotify,
      ...props,
    })
    assert.equal(api().canSubmit, true)
    return api
  }
  const importRecipe = async (data = handheld, props = {}) => {
    const api = reviewRecipe(data, props)
    await step(() => api().submit())
    assert.equal(api().state, "closed")
  }
  const verify = (stage) => {
    const id = stages[stage][0]
    assert.equal(fields.get(id), "launcher")
    const [args, env] = resolveGame(platform.data, id)
    assert.deepEqual(
      args,
      stages[stage][2] ? ["/fixture/game", "-novid"] : ["/fixture/game"],
    )
    checkLaunch(stage, id, env, args.filter((x) => x === "-novid").length)
  }
  const setupGames = async () => {
    await step(() => p().apply())
    assert.equal(p().originalLaunchOptions, marker)
    assert.equal(fields.get(hollow), "")
    assert.ok(
      platform.backups.some(
        (row) => row.key === portal && row.command === marker,
      ),
    )
    await step(() =>
      p().setOriginalLaunchOptions("DLO_QA_ORIG=edited %command%"),
    )
    const history = startMachine(t, backupsMachine, backups, {
      settings,
      platform,
      profileKey: portal,
      capabilities: store.capabilities,
      onNotify,
    })
    await settle()
    const row = history.api().backups.find((item) => item.command === marker)
    assert.ok(row)
    await step(() => history.api().restore(row.id))
    assert.equal(p().originalLaunchOptions, marker)
    await importRecipe()
    await importRecipe()
    assert.equal(platform.data.launchOptions.length, 7)
    assert.equal(platform.data.environmentVariableMerges.length, 1)
    const create = edit(undefined, {
      mode: "create",
      defaultValue: {
        id: "30",
        name: "QA 30",
        on: "DLO_QA_30=enabled %command%",
      },
    })
    await step(() => create().setField("enableGlobally", true))
    await step(() => create().confirm())
    await step(() => create().submit())
    assert.ok(
      platform.data.launchOptions.find((x) => x.id === "30")?.enableGlobally,
    )
    for (const id of ["skip", "overlay", "cpu", "gpu"])
      await step(() => p().toggleOption(id, true))
    await step(() => p().toggleOption("30", false))
    await step(() => h().apply())
    verify("setup")
    verify("control")
  }
  const prepare = async () => {
    await setupGames()
    const toggle = edit("30")
    for (const valueId of ["qa-quality", "qa-fps"]) {
      await step(() => {
        toggle().setField("valueId", valueId)
        toggle().blurValueId()
      })
      assert.equal(
        platform.data.launchOptions.find((x) => x.id === "30").valueId,
        valueId,
      )
    }
    await settings.load()
    verify("corrected")
    verify("independent")
  }
  return {
    settings,
    platform,
    store,
    sync,
    fields,
    step,
    p,
    h,
    edit,
    verify,
    setupGames,
    prepare,
    reviewRecipe,
    importRecipe,
    automate,
  }
}
