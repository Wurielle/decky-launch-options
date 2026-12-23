// Run on SteamOS with Steam and Decky open. See ../README.md.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { exercise } from "./session.mjs"

assert.equal(process.platform, "linux", "Run on SteamOS")
assert.notEqual(
  process.getuid(),
  0,
  "Permission checks require an unprivileged user",
)
const plugin = join(homedir(), "homebrew/plugins/Launch Options")
const bundle = readFileSync(join(plugin, "dist/index.js"), "utf8")
const endpoint = "http://127.0.0.1:8080"
const targets = await (await fetch(endpoint + "/json/list")).json()
const steam = targets.find((t) => t.title === "SharedJSContext")
assert.ok(steam, "Open Steam and enable local CEF debugging")
const socket = new WebSocket(
  "ws://127.0.0.1:8080" + new URL(steam.webSocketDebuggerUrl).pathname,
)
await new Promise((ok, fail) => {
  socket.onopen = ok
  socket.onerror = fail
})
let seq = 0
async function evaluate(method, params) {
  const id = ++seq
  const reply = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("Timed out in Steam UI")),
      15000,
    )
    socket.onmessage = ({ data }) => {
      const msg = JSON.parse(data)
      if (msg.id !== id) return
      clearTimeout(timer)
      resolve(msg)
    }
    socket.send(JSON.stringify({ id, method, params }))
  })
  if (reply.error) throw Error(reply.error.message)
  if (reply.result.exceptionDetails)
    throw Error(
      reply.result.exceptionDetails.exception?.description ??
        reply.result.exceptionDetails.text,
    )
  return reply.result.result
}

// Only the test driver holds this object handle. No global bindings or HTTP server.
function session(exercise, bundle) {
  let wake, resolveCall, rejectCall
  const queue = []
  const send = (message) => {
    queue.push(message)
    wake?.()
  }
  let serial = Promise.resolve()
  function rpc(method, ...args) {
    const job = serial.then(
      () =>
        new Promise((resolve, reject) => {
          resolveCall = resolve
          rejectCall = reject
          send({ method, args })
        }),
    )
    serial = job.catch(() => {})
    return job
  }
  exercise(bundle, rpc).then(
    () => send({ done: true }),
    (error) => send({ failure: String(error.stack || error) }),
  )
  return async (reply) => {
    if (reply?.error) rejectCall(Error(reply.error))
    else if (reply) resolveCall(reply.value)
    if (!queue.length)
      await new Promise((resolve) => {
        wake = resolve
      })
    wake = undefined
    return queue.shift()
  }
}

const home = mkdtempSync("/tmp/dlo-advanced-")
const root = join(home, ".dlo")
const env = {
  HOME: home,
  PATH: "/usr/bin:/bin",
  LANG: "C.UTF-8",
  STEAM_COMPAT_APP_ID: "400",
}
function call(method, args = []) {
  const result = execFileSync(
    "python3",
    ["-IB", join(import.meta.dirname, "handler.py"), plugin],
    {
      input: JSON.stringify([method, args]),
      cwd: home,
      env,
      encoding: "utf8",
      timeout: 5000,
      stdio: ["pipe", "pipe", "pipe"],
    },
  )
  return JSON.parse(result)
}
const backups = join(root, "backups/400")
function handle(method, args) {
  if (method === "probeFailures") return process.argv.includes("--faults")
  if (method === "denyHistory") {
    chmodSync(backups, 0)
    return true
  }
  if (method === "check") {
    console.log("PASS", args[0])
    return true
  }
  if (method === "files") {
    const dir = join(root, "backups", args[0] === "400" ? "400" : "367520")
    return readdirSync(dir)
      .sort()
      .reverse()
      .map((file) => readFileSync(join(dir, file), "utf8"))
  }
  if (method === "writable") {
    chmodSync(args[0] === "settings" ? root : backups, args[1] ? 0o700 : 0o500)
    return true
  }
  if (method === "launch") {
    // Only allow the inert executable and the exact options entered in this run.
    const data = call("get_settings")
    const profile = data.profiles["400"]
    assert.deepEqual(data.launchOptions, [])
    assert.equal(profile.originalLaunchOptions, "DLO_QA=portal %command%")
    assert.equal(profile.overrideCommand, '/usr/bin/printf "QA replacement"')
    assert.equal(profile.overrideCommandEnabled, true)
    return execFileSync(
      "python3",
      ["-B", join(plugin, "run.py"), "/usr/bin/false"],
      { cwd: home, env, encoding: "utf8", timeout: 5000 },
    )
  }
  return call(method, args)
}
try {
  call("prepare")
  const { objectId } = await evaluate("Runtime.evaluate", {
    expression:
      "(" + session + ")((" + exercise + ")," + JSON.stringify(bundle) + ")",
  })
  let reply
  while (true) {
    const { value } = await evaluate("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: "function(reply){return this(reply)}",
      arguments: [{ value: reply ?? null }],
      awaitPromise: true,
      returnByValue: true,
    })
    if (value.failure) throw Error(value.failure)
    if (value.done) break
    try {
      reply = { value: handle(value.method, value.args) }
    } catch (error) {
      reply = { error: error.stderr?.toString() || error.message }
    }
  }
} finally {
  socket.close()
  for (const path of [root, backups]) {
    try {
      chmodSync(path, 0o700)
    } catch (error) {
      if (error.code !== "ENOENT") throw error
    }
  }
  rmSync(home, { recursive: true, force: true })
}
