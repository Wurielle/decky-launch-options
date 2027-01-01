// Called only by the Rust loopback fixture. Execute the local production
// callback, never code received over the socket.
const assert = require("node:assert/strict")
const { readFileSync, writeFileSync } = require("node:fs")
const { join } = require("node:path")
const { runInNewContext } = require("node:vm")

async function main() {
  const file = process.argv[2]
  const args = JSON.parse(readFileSync(0, "utf8"))
  const id = 0xc000002a
  const account = "76561197960265770"
  const initial = readFileSync(file, "utf8")
  const details = {
    unAppID: id | 0,
    strDisplayName: "Game",
    strShortcutExe: '"C:\\Games Beta\\Game.exe"',
    strShortcutStartDir: "C:\\Games Beta",
    strLaunchOptions: "never use this field",
  }
  let notify,
    writes = 0,
    stops = 0
  const apps = {
    RegisterForAppDetails(appId, callback) {
      assert.equal(appId, id)
      notify = (value) =>
        callback({ ...details, strShortcutLaunchOptions: value })
      callback(details)
      queueMicrotask(() => notify(initial))
      return { unregister: () => stops++ }
    },
    SetAppLaunchOptions(appId, value) {
      assert.equal(appId, id)
      assert.equal(args.change.expected, initial)
      assert.equal(value, args.change.value)
      writes++
      writeFileSync(file, value)
      notify(initial)
      queueMicrotask(() => notify(value))
    },
  }
  const source = readFileSync(
    join(__dirname, "../src/shortcuts/details.js"),
    "utf8",
  )
  const read = runInNewContext("(" + source + "\n)", {
    App: { m_CurrentUser: { strSteamID: account } },
    SteamClient: { Apps: apps },
    location: { origin: "https://steamloopback.host" },
    clearTimeout,
    setTimeout,
  })
  const result = await read(args)
  assert.equal(stops, 1)
  assert.equal(
    writes,
    Number(args.change?.expected === initial && args.change.value !== initial),
  )
  process.stdout.write(JSON.stringify(result))
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
