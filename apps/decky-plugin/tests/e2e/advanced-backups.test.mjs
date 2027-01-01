import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { appPage, compileView } from "./advanced-page.mjs"
import * as machines from "launch-options-core/machines"
import { formatBackupDate } from "launch-options-core/machines/backups"
import { settle, startMachine } from "launch-options-core/testing/machine"
import { journey } from "./fixture.mjs"
import { portal, marker } from "./launches.mjs"

// Render the modal's messages and menu props with a live vanilla Zag service.
const loadModal = compileView("components/launch-options-backups-modal.tsx")

function backupAction(fixture, page, label, showModal) {
  const render = appPage(page().profileKey, fixture, showModal)
  const menu = render().find(
    (row) => row.label === "Original launch options backups",
  )
  return menu.children.actions.find((item) => item.label === label).onSelected
}

async function show(t, fixture, page) {
  const { settings, platform, step } = fixture
  await step(() => page().selectTab("__advanced"))
  assert.equal(page().activeTab, "__advanced")
  const { profileKey, capabilities } = page()
  let history, confirmation, modal
  const close = t.mock.fn(() => history.actor.stop())
  const showModal = (wrapper) => {
    modal = wrapper.children
    return { Close: close }
  }
  await step(backupAction(fixture, page, "Show", showModal))
  assert.equal(modal.type, "backups")
  assert.equal(modal.profileKey, profileKey)
  const useMachine = (machine, props) => {
    history ??= startMachine(t, machine, machines.connectBackups, props)
    return history.actor.service
  }
  const jsx = (_, props) => props
  const modules = {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "@zag-js/react": { useMachine },
    "launch-options-core/machines": machines,
    "launch-options-core/machines/backups": { formatBackupDate },
    "../../../components/plugin-provider": {
      usePlugin: () => ({ settings, platform, store: { capabilities } }),
      useConfirmation(api, pending) {
        confirmation = pending && api
      },
    },
  }
  const exports = {}
  loadModal(exports, (id) => modules[id] ?? {})
  const render = () => exports.LaunchOptionsBackupsModal(modal).children
  render()
  await settle()
  assert.equal(history.api().state, "ready")
  return {
    close,
    render,
    dialog() {
      render()
      return confirmation
    },
    commands: () => render().map((row) => row.description),
    select(command, label) {
      const row = render().find((item) => item.description === command)
      const action = row.children.actions.find((item) => item.label === label)
      return step(action.onSelected)
    },
  }
}

test("Advanced backups restore an earlier command and delete only this game's history", async (t) => {
  const fixture = await journey(t)
  const { p, h, platform, fields, step } = fixture
  const copied = []
  platform.copyToClipboard = async (text) => copied.push(text)
  const empty = "No original launch options backups found for this app."
  const initial = await show(t, fixture, p)
  assert.equal(initial.render(), empty)
  initial.close()

  await step(p().apply)
  assert.equal(p().originalLaunchOptions, marker)
  const previous = "DLO_QA_ORIG=previous %command%"
  const edited = "DLO_QA_ORIG=edited %command%"
  const other = "DLO_QA_ORIG=hollow %command%"
  // Reapply after a Revert to capture distinct commands in both games.
  for (const [page, command] of [
    [p, previous],
    [p, edited],
    [h, other],
  ]) {
    await step(() => page().setOriginalLaunchOptions(command))
    await step(page().revert)
    await step(page().apply)
  }
  const list = await show(t, fixture, p)
  assert.deepEqual(list.commands(), [marker, previous, edited])
  await list.select(marker, "Copy to clipboard")
  assert.deepEqual(copied, [marker])
  assert.equal(p().originalLaunchOptions, edited)
  assert.equal(list.close.mock.callCount(), 0)
  await list.select(marker, "Restore")
  assert.equal(list.close.mock.callCount(), 1)

  function checkCommands() {
    assert.equal(fields.get(portal), "launcher")
    assert.equal(p().currentCommand, "launcher")
    assert.equal(p().originalLaunchOptions, marker)
    assert.equal(platform.data.profiles[portal].originalLaunchOptions, marker)
    assert.equal(h().originalLaunchOptions, other)
    assert.equal(h().currentCommand, "launcher")
  }
  checkCommands()
  const reopened = await show(t, fixture, p)
  await reopened.select(previous, "Delete")
  assert.equal(reopened.dialog().pendingConfirmation.type, "deleteBackup")
  await step(reopened.dialog().cancel)
  assert.equal(reopened.dialog(), null)
  assert.deepEqual(reopened.commands(), [marker, previous, edited])
  await reopened.select(previous, "Delete")
  await step(reopened.dialog().confirm)
  assert.deepEqual(reopened.commands(), [marker, edited])
  checkCommands()
  reopened.close()

  await step(backupAction(fixture, p, "Delete all"))
  assert.equal(p().pendingConfirmation.type, "deleteAllBackups")
  await step(p().cancel)
  assert.equal(p().pendingConfirmation, null)
  const retained = await show(t, fixture, p)
  assert.deepEqual(retained.commands(), [marker, edited])
  retained.close()
  await step(backupAction(fixture, p, "Delete all"))
  await step(p().confirm)
  checkCommands()
  assert.deepEqual(await platform.listBackups(portal), [])
  assert.equal((await show(t, fixture, p)).render(), empty)
  assert.deepEqual((await show(t, fixture, h)).commands(), [other])
})

// Exercise the same cold-start Python handlers used in the Deck fixture.
// Both settings and history use a disposable home. Steam stays in memory.
test(
  "Advanced shows permission failures, preserves Original and retries after access returns",
  { skip: process.platform !== "linux" || process.getuid() === 0 },
  async (t) => {
    const home = mkdtempSync("/tmp/dlo-advanced-")
    const directory = home + "/.dlo/backups/" + portal
    t.after(() => {
      if (existsSync(directory)) chmodSync(directory, 0o700)
      rmSync(home, { recursive: true, force: true })
    })
    function call(method, ...args) {
      const result = spawnSync(
        process.env.PYTHON || "python3",
        [
          "-IB",
          fileURLToPath(new URL("./deck/handler.py", import.meta.url)),
          fileURLToPath(new URL("../../../../", import.meta.url)),
        ],
        {
          cwd: home,
          env: { HOME: home, PATH: process.env.PATH },
          input: JSON.stringify([method, args]),
          encoding: "utf8",
          timeout: 5000,
        },
      )
      if (result.error) throw result.error
      if (result.status !== 0)
        throw Error(result.stderr.trim().split("\n").at(-1))
      return JSON.parse(result.stdout)
    }

    const notes = []
    const fixture = await journey(t, (n) => notes.push(n))
    const { p, platform, fields, store, step } = fixture
    platform.saveSettings = async (data) => call("set_settings", data)
    platform.loadSettings = async () => call("get_settings")
    platform.listBackups = async (id) =>
      call("get_original_launch_options_backups", id)
    platform.saveBackup = async (id, value) =>
      call("backup_original_launch_options", id, value)
    platform.deleteAllBackups = async (id) =>
      call("delete_original_launch_options_backups", id)

    await platform.saveBackup(portal, "earlier")
    await platform.saveBackup(portal, "previous")
    await step(p().apply)
    const previous = await platform.listBackups(portal)
    const commands = [marker, "previous", "earlier"]
    assert.deepEqual(
      previous.map((row) => row.command),
      commands,
    )
    const initial = await platform.loadSettings()
    chmodSync(directory, 0)
    const history = await show(t, fixture, p)
    const [alert, reload] = history.render()
    assert.equal(alert.role, "alert")
    assert.match(
      alert.children,
      /^Failed to load backups\. .*Permission denied/,
    )
    assert.equal(reload.children, "Reload")
    chmodSync(directory, 0o700)
    await step(reload.onClick)
    assert.deepEqual(history.commands(), commands)
    history.close()

    chmodSync(directory, 0)
    notes.length = 0
    await step(backupAction(fixture, p, "Delete all"))
    await step(p().confirm)
    assert.deepEqual(
      notes.map((n) => n.title),
      ["Failed to delete backups"],
    )
    chmodSync(directory, 0o700)
    assert.deepEqual(await platform.listBackups(portal), previous)
    assert.deepEqual(await platform.loadSettings(), initial)
    await step(p().revert)
    const blocked = "DLO_QA=blocked %command%"
    await store.writeAppCommand(portal, blocked)
    await settle()
    assert.equal(p().currentCommand, blocked)
    const beforeApply = await platform.loadSettings()
    chmodSync(directory, 0o500)
    notes.length = 0
    await step(p().apply)
    assert.deepEqual(
      notes.map((n) => n.title),
      ["Failed to apply DLO command"],
    )
    assert.match(notes[0].body, /Permission denied/)
    assert.equal(fields.get(portal), blocked)
    assert.equal(p().originalLaunchOptions, "")
    assert.deepEqual(await platform.loadSettings(), beforeApply)
    assert.deepEqual(await platform.listBackups(portal), previous)

    chmodSync(directory, 0o700)
    await step(p().apply)
    assert.equal(notes.at(-1).title, "Applied DLO command")
    assert.equal(fields.get(portal), "launcher")
    assert.equal(p().originalLaunchOptions, blocked)
    assert.equal(
      (await platform.loadSettings()).profiles[portal].originalLaunchOptions,
      blocked,
    )
    const recovered = await show(t, fixture, p)
    assert.deepEqual(recovered.commands(), [blocked, ...commands])
    recovered.close()
    await step(backupAction(fixture, p, "Delete all"))
    await step(p().confirm)
    assert.equal(notes.at(-1).title, "Deleted original launch options backups")
    assert.deepEqual(await platform.listBackups(portal), [])
  },
)
