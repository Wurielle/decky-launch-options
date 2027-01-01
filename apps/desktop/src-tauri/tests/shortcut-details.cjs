// Run with node --test tests/shortcut-details.cjs from src-tauri.
const { readFileSync } = require("node:fs")
const { join } = require("node:path")
const { runInNewContext } = require("node:vm")
const { test } = require("node:test")
const assert = require("node:assert/strict")
const source = readFileSync(
  join(__dirname, "../src/shortcuts/details.js"),
  "utf8",
)
const account = "76561197960265770"
const entry = {
  id: 0xc000002a,
  name: "Game",
  exe: '"path with spaces"',
  dir: "",
}
const original = "-live"
const change = { expected: original, value: "~/.dlo/run %command%" }

async function run({
  override,
  update,
  user = account,
  behavior = "confirm",
  missing,
  cached,
} = {}) {
  const calls = []
  let callback,
    unsubscribed = 0
  const details = {
    unAppID: entry.id | 0,
    strDisplayName: entry.name,
    strShortcutExe: entry.exe,
    strShortcutStartDir: entry.dir,
    strShortcutLaunchOptions: original,
    strLaunchOptions: "ordinary field must be ignored",
    ...override,
  }
  const apps = {
    RegisterForAppDetails(id, fn) {
      assert.equal(id, entry.id)
      callback = fn
      if (cached) fn({ ...details, ...cached })
      queueMicrotask(() => fn(details))
      return { unregister: () => unsubscribed++ }
    },
    SetAppLaunchOptions(id, value) {
      calls.push([id, value])
      if (behavior === "throw") throw new Error("rejected")
      if (behavior === "silent") return
      if (behavior === "switch")
        context.App.m_CurrentUser.strSteamID = "different"
      callback(details) // A repeated initial value is not a confirmation.
      queueMicrotask(() =>
        callback({
          ...details,
          strShortcutLaunchOptions: behavior === "mismatch" ? "-other" : value,
        }),
      )
    },
  }
  if (missing) delete apps.SetAppLaunchOptions
  const context = {
    App: { m_CurrentUser: { strSteamID: user } },
    SteamClient: { Apps: apps },
    location: { origin: "https://steamloopback.host" },
    clearTimeout,
    setTimeout: (fn) => setTimeout(fn, 30),
  }
  const action = runInNewContext("(" + source + "\n)", context)
  const [result] = await action({
    account,
    entries: [entry],
    change: update,
    deadline: Date.now() + 3000,
  })
  assert.equal(unsubscribed, missing || user !== account ? 0 : 1)
  return { calls, result }
}

test("read and validation never issue a setter", async () => {
  for (const update of [null, { expected: original, value: original }]) {
    const { result, calls } = await run({ update })
    assert.equal(result.value, original)
    assert.deepEqual(calls, [])
  }
})

test("a cached partial notification waits for verified details before read or write", async () => {
  const cached = { strShortcutLaunchOptions: undefined }
  for (const update of [null, change]) {
    const { result, calls } = await run({ cached, update })
    assert.equal(result.value, update?.value ?? original)
    assert.deepEqual(calls, update ? [[entry.id, update.value]] : [])
  }
  // Do not ignore a mismatched identity even if a later notification matches.
  const { calls } = await run({
    cached: { ...cached, strDisplayName: "Different" },
    update: change,
  })
  assert.deepEqual(calls, [])
})

test("signed shortcut IDs resolve to the original unsigned app ID and exact value", async () => {
  for (const value of [change.value, "", "' \"); \n日本語 $()"]) {
    const { result, calls } = await run({ update: { ...change, value } })
    assert.equal(result.value, value)
    assert.deepEqual(calls, [[entry.id, value]])
  }
})

test("reject a different account, recycled ID, missing field, lost API or stale command", async () => {
  for (const options of [
    { user: "different" },
    { missing: true },
    { override: { unAppID: 7 } },
    { override: { unAppID: entry.id + 2 ** 32 } },
    { override: { unAppID: entry.id - 2 ** 33 } },
    { override: { strDisplayName: "Other" } },
    { override: { strShortcutExe: undefined } },
    { override: { strShortcutStartDir: "/other" } },
    { override: { strShortcutLaunchOptions: undefined } },
    { override: { strShortcutLaunchOptions: "-external" } },
  ]) {
    const { result, calls } = await run({ ...options, update: change })
    assert.equal(result?.value, undefined)
    assert.deepEqual(calls, [])
  }
})

test("reject thrown, silent, conflicting and cross-account writes without retry", async () => {
  for (const behavior of ["throw", "silent", "mismatch", "switch"]) {
    const { result, calls } = await run({ behavior, update: change })
    assert.equal(result?.value, undefined)
    assert.deepEqual(calls, [[entry.id, change.value]])
  }
})
