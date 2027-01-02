import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { compileFunction } from "node:vm"
import ts from "typescript"
import * as steam from "../../src/adapters/decky/steam.ts"
import * as shared from "launch-options-core/shared"
import * as utils from "launch-options-core/utils"
import * as profileActions from "launch-options-core/settings/profile-actions"
import { createSettingsService } from "launch-options-core/settings-service"
import {
  appLaunchOptionsMachine,
  connect,
} from "launch-options-core/machines/app-launch-options"
import {
  backupsMachine,
  connect as backups,
} from "launch-options-core/machines/backups"
import { createPreferencesStore } from "launch-options-core/preferences-store"
import { createLaunchOptionsSyncService } from "launch-options-core/launch-options-sync-service"
import { setup } from "launch-options-core/testing/core"
import { settle, startMachine } from "launch-options-core/testing/machine"
import { resolveGame } from "./fixture.mjs"
import { appPage } from "./advanced-page.mjs"

// Steam assigns the high-bit ID locally. This fixture uses a synthetic one.
const id = "3098765432"
const args = [
  "run",
  "--branch=stable",
  "--arch=x86_64",
  "--command=/app/bin/chrome",
  "--file-forwarding",
  "com.google.Chrome",
  "@@u",
  "@@",
]
const original = args.map((x) => JSON.stringify(x)).join(" ")
const info = {
  COMMAND: "~/.dlo/run %command%",
  SHORT_SH_COMMAND_PATH: "~/.dlo/run",
  FULL_SH_COMMAND_PATH: "/home/deck/.dlo/run",
}

async function chrome(t, launchOptions = []) {
  const { platform, settings } = setup(t)
  platform.data.launchOptions = launchOptions
  const listeners = new Set()
  const writes = []
  let live = original
  const details = () => ({
    strShortcutExe: '"/usr/bin/flatpak"',
    strShortcutLaunchOptions: live,
    strLaunchOptions: "--wrong-field",
  })
  const changeField = (value) => {
    live = value
    queueMicrotask(() => {
      for (const notify of [...listeners]) notify(details())
    })
  }
  globalThis.window = new EventTarget()
  globalThis.SteamClient = {
    Apps: {
      RegisterForAppDetails(appId, notify) {
        assert.equal(appId, Number(id))
        listeners.add(notify)
        queueMicrotask(() => {
          if (listeners.has(notify)) notify(details())
        })
        return { unregister: () => listeners.delete(notify) }
      },
      SetAppLaunchOptions(appId, value) {
        assert.equal(appId, Number(id))
        writes.push(value)
        changeField(value)
      },
    },
  }
  const store = new steam.SteamDeckyStoreAdapter({
    getInfo: async () => info,
    isLauncherReady: async () => true,
    // VDF may still have the previous value while Steam acknowledges writes.
    readShortcut: async () => original,
  })
  const prefs = createPreferencesStore(platform, store.autoManageScopes)
  const sync = createLaunchOptionsSyncService(store, settings, prefs)
  await settings.load()
  let snapshot
  const stop = store.subscribeApp(id, (s) => {
    snapshot = s
  })
  t.after(() => {
    stop()
    delete globalThis.SteamClient
    delete globalThis.window
    assert.equal(listeners.size, 0)
  })
  await settle()
  assert.equal(snapshot.autoManageScopeId, "steam-non-steam")
  assert.equal(snapshot.currentCommand, original)
  assert.equal(prefs.state.autoManageByScope.steam, true)
  assert.equal(prefs.state.autoManageByScope["steam-non-steam"], false)
  return {
    platform,
    store,
    settings,
    prefs,
    sync,
    writes,
    changeField,
    get snapshot() {
      return snapshot
    },
  }
}

async function shortcutPage(t) {
  const app = await chrome(t)
  const notes = []
  const { actor, api } = startMachine(t, appLaunchOptionsMachine, connect, {
    ...app,
    preferences: app.prefs,
    appId: id,
    onNotify: (note) => notes.push(note),
  })
  await settle()
  const render = appPage(id, { api })
  const warning = (tab = "Local") => {
    const [row] = render(tab)
    if (!row?.message) return
    const [title, body, controls] = row.type(row).children
    assert.equal(title.children.children, "Inactive")
    assert.equal(
      body.children,
      app.prefs.state.autoManageByScope["steam-non-steam"] &&
        !api().disableAutoManage
        ? "The DLO command is missing from this app's launch options."
        : "Auto-manage Non-Steam App Launch Options is off and the DLO command is not present in the app's launch options.",
    )
    if (!controls) return {}
    const list = controls.type(controls)
    assert.equal(list.navEntryPreferPosition, "preferred")
    const control = list.children
    assert.equal(control.control, "value")
    const focus = control.type(control)
    assert.equal(focus.type, "focusable")
    assert.equal(focus.preferredFocus, true)
    const button = focus.children
    assert.equal(button.type, "dialogButton")
    assert.equal(button.children, "Apply DLO command")
    return { button, focus }
  }
  const advanced = () =>
    render().find((row) => row.label === "Apply DLO command for this app")
  return { ...app, api, actor, notes, warning, advanced }
}

test("Inactive Apply and Advanced share a single guarded shortcut write", async (t) => {
  const { api, actor, notes, warning, advanced, prefs, platform, writes } =
    await shortcutPage(t)
  const { button, focus } = warning()
  assert.equal(button.disabled, false)
  assert.equal(warning("Global").button.disabled, false)
  const other = advanced()
  assert.equal(other.children, "Apply")
  assert.deepEqual(writes, [])
  const gate = Promise.withResolvers()
  const save = platform.saveBackup.bind(platform)
  platform.saveBackup = async (...args) => {
    await gate.promise
    await save(...args)
  }
  focus.onGamepadFocus()
  button.onClick()
  button.onClick()
  other.onClick()
  await settle()
  assert.equal(warning().button.disabled, true)
  assert.equal(advanced().disabled, true)
  assert.deepEqual(writes, [])
  gate.resolve()
  await settle()
  assert.deepEqual(writes, [info.COMMAND])
  assert.deepEqual(
    platform.backups.map((row) => row.command),
    [original],
  )
  assert.equal(api().originalLaunchOptions, original)
  assert.equal(api().activeTab, "local")
  assert.equal(prefs.state.autoManageByScope["steam-non-steam"], false)
  assert.equal(warning(), undefined)
  assert.equal(advanced(), undefined)
  assert.deepEqual(
    notes.map((n) => n.title),
    ["Applied DLO command"],
  )
  actor.stop()
})

test("Inactive Apply respects unavailable actions, pending dialogs and stale commands", async (t) => {
  const { actor, warning, advanced, api, store, writes, changeField, notes } =
    await shortcutPage(t)
  const stale = warning().button
  store.capabilities.manualApply = false
  assert.deepEqual(warning(), {})
  assert.equal(advanced(), undefined)
  stale.onClick()
  await settle()
  store.capabilities.manualApply = true
  api().requestDeleteAllBackups()
  await settle()
  assert.equal(warning().button.disabled, true)
  assert.equal(advanced().disabled, true)
  stale.onClick()
  await settle()
  assert.deepEqual(writes, [])
  assert.deepEqual(notes, [])
  api().cancel()
  changeField(original + ' "--new"')
  await settle()
  stale.onClick()
  await settle()
  assert.deepEqual(writes, [])
  assert.equal(notes.at(-1).title, "Failed to apply DLO command")
  assert.equal(warning().button.disabled, false)
  actor.stop()
})

test("Inactive waits for verified shortcut data even after a skipped automatic Apply", async (t) => {
  const { actor, warning, changeField, writes, prefs, sync } =
    await shortcutPage(t)
  prefs.setState((state) => {
    state.autoManageByScope["steam-non-steam"] = true
  })
  await settle()
  assert.equal(warning().button.disabled, false)
  changeField(undefined)
  await settle()
  await sync.autoApplyIfEligible(id)
  assert.equal(warning(), undefined)
  changeField(original)
  await settle()
  assert.deepEqual(writes, [])
  warning().button.onClick()
  await settle()
  assert.deepEqual(writes, [info.COMMAND])
  assert.equal(warning(), undefined)
  assert.equal(prefs.state.autoManageByScope["steam-non-steam"], true)
  actor.stop()
})

test("Inactive Apply preserves a shortcut on backup denial and allows retry", async (t) => {
  const { actor, warning, platform, writes, notes, api, prefs } =
    await shortcutPage(t)
  prefs.setState((state) => {
    state.autoManageByScope["steam-non-steam"] = true
  })
  await settle()
  assert.equal(warning().button.disabled, false)
  api().setDisableAutoManage(true)
  await settle()
  const before = structuredClone(platform.data)
  const save = platform.saveBackup
  platform.saveBackup = async () => {
    throw Error("Permission denied")
  }
  warning().button.onClick()
  await settle()
  assert.deepEqual(writes, [])
  assert.deepEqual(platform.data, before)
  assert.equal(notes.at(-1).title, "Failed to apply DLO command")
  assert.match(notes.at(-1).body, /Permission denied/)
  platform.saveBackup = save
  const retry = warning().button
  assert.equal(retry.disabled, false)
  retry.onClick()
  await settle()
  assert.deepEqual(writes, [info.COMMAND])
  assert.equal(notes.at(-1).title, "Applied DLO command")
  assert.equal(warning(), undefined)
  assert.equal(api().disableAutoManage, true)
  assert.equal(prefs.state.autoManageByScope["steam-non-steam"], true)
  actor.stop()
})

for (const automatic of [false, true]) {
  test(
    "Google Chrome Flatpak preserves quoted shortcut arguments through " +
      (automatic ? "non-Steam automation" : "manual Apply and Revert"),
    async (t) => {
      const app = await chrome(t)
      const { platform, settings, sync, prefs, writes } = app
      await sync.autoApplyIfEligible(id)
      assert.deepEqual(writes, [])
      assert.equal(platform.data.profiles?.[id], undefined)
      const enable = (value) =>
        prefs.setState((state) => {
          state.autoManageByScope["steam-non-steam"] = value
        })
      if (automatic) {
        enable(true)
        await sync.autoApplyIfEligible(id)
        enable(false)
      } else await sync.applyManagedCommand(app.snapshot)
      await settle()
      await settings.load()
      assert.deepEqual(writes, [info.COMMAND])
      assert.equal(platform.data.profiles[id].originalLaunchOptions, original)
      assert.ok(
        platform.backups.some(
          (row) => row.key === id && row.command === original,
        ),
      )
      assert.deepEqual(resolveGame(platform.data, id, "/usr/bin/flatpak"), [
        ["/usr/bin/flatpak", ...args],
        {},
      ])
      await sync.revertToOriginal(app.snapshot)
      await settle()
      assert.deepEqual(writes, [info.COMMAND, original])
      assert.equal(app.snapshot.currentCommand, original)
      assert.equal(settings.actions.getAppOriginalLaunchOptions(id), "")
    },
  )
}

// Register the production event listeners against the same services as Apply.
function companion(t, { store, settings, sync }) {
  const { outputText } = ts.transpileModule(
    readFileSync(
      new URL("../../src/app-launch-options-api.ts", import.meta.url),
      "utf8",
    ),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  )
  const modules = {
    "launch-options-core/shared": shared,
    "launch-options-core/utils": utils,
    "launch-options-core/settings/profile-actions": profileActions,
    "./adapters/decky": steam,
  }
  const api = {}
  compileFunction(outputText, ["exports", "require", "window"])(
    api,
    (name) => modules[name],
    window,
  )
  t.after(
    api.registerAppLaunchOptionsApi({
      settings,
      sync,
      store,
      platform: { getInfo: async () => info },
      lifecycle: store.lifecycle,
    }),
  )
  return (type, state) =>
    new Promise((onResult) => {
      window.dispatchEvent(
        new CustomEvent(type, { detail: { appid: id, state, onResult } }),
      )
    })
}

test("A companion toggles Chrome arguments before and after manual Apply with shortcut automation off", async (t) => {
  const option = shared.launchOptionFactory({
    id: "isolated",
    name: "Isolated Chrome",
    on: '%command% --no-first-run "--user-data-dir=/fixture/QA Profile" about:blank',
  })
  const app = await chrome(t, [option])
  const request = companion(t, app)
  const { platform, sync, writes } = app
  const check = (result, managed, ids) => {
    assert.equal(result.ok, true, result.error)
    assert.equal(result.appid, Number(id))
    assert.equal(result.managed, managed)
    assert.deepEqual(
      result.launchOptions.map((item) => item.id),
      ids,
    )
  }
  const set = (isolated) => request("dlo-set-app-launch-options", { isolated })
  check(await set(true), false, ["isolated"])
  assert.deepEqual(writes, [])
  assert.equal(app.snapshot.currentCommand, original)

  await sync.applyManagedCommand(app.snapshot)
  check(await request("dlo-get-app-launch-options"), true, ["isolated"])
  assert.deepEqual(resolveGame(platform.data, id, "/usr/bin/flatpak"), [
    [
      "/usr/bin/flatpak",
      ...args,
      "--no-first-run",
      "--user-data-dir=/fixture/QA Profile",
      "about:blank",
    ],
    {},
  ])
  check(await set(false), true, [])
  assert.deepEqual(writes, [info.COMMAND])
  assert.equal(app.snapshot.currentCommand, info.COMMAND)
  assert.deepEqual(resolveGame(platform.data, id, "/usr/bin/flatpak"), [
    ["/usr/bin/flatpak", ...args],
    {},
  ])
})

test("Chrome restores an older Flatpak backup through reopen, argument resolution and Revert", async (t) => {
  const app = await chrome(t)
  const { platform, store, settings, sync, prefs, writes } = app
  await sync.applyManagedCommand(app.snapshot)
  await sync.revertToOriginal(app.snapshot)
  const newer = original + ' "--profile-directory=Profile 2"'
  app.changeField(newer)
  await settle()
  await sync.applyManagedCommand(app.snapshot)
  assert.equal(platform.data.profiles[id].originalLaunchOptions, newer)

  const history = startMachine(t, backupsMachine, backups, {
    platform,
    settings,
    profileKey: id,
    capabilities: store.capabilities,
  })
  await settle()
  const rows = history.api().backups
  assert.deepEqual(
    rows.map((row) => row.command),
    [original, newer],
  )
  history.api().restore(rows.find((row) => row.command === original).id)
  await settle()
  await settings.flush()
  history.actor.stop()
  settings.dispose()

  const reopened = createSettingsService(platform)
  t.after(() => reopened.dispose())
  await reopened.load()
  assert.equal(reopened.actions.getAppOriginalLaunchOptions(id), original)
  assert.equal(app.snapshot.currentCommand, info.COMMAND)
  assert.deepEqual(resolveGame(platform.data, id, "/usr/bin/flatpak"), [
    ["/usr/bin/flatpak", ...args],
    {},
  ])
  const freshSync = createLaunchOptionsSyncService(store, reopened, prefs)
  await freshSync.revertToOriginal(app.snapshot)
  assert.deepEqual(writes, [info.COMMAND, original, info.COMMAND, original])
  assert.equal(app.snapshot.currentCommand, original)
})
