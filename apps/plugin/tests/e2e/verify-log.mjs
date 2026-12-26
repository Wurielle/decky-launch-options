import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { checkLaunch } from "./launches.mjs"

// Consume only the filtered launch records described in README.md.
const [file, ...stages] = process.argv.slice(2)
assert.ok(
  file && stages.length,
  "Provide a filtered log and the expected launch stages in order",
)
const records = readFileSync(file, "utf8")
  .trim()
  .split(/(?=^Timestamp:)/m)
assert.equal(
  records.length,
  stages.length,
  "Expected one fresh record for every launch",
)
let previous = -Infinity
for (const [i, record] of records.entries()) {
  const [timestamp, app, ...lines] = record.trim().split(/\r?\n/)
  const time = Date.parse(timestamp.match(/^Timestamp: (.+)$/)?.[1])
  assert.ok(time > previous, "Invalid, repeated or out-of-order launch time")
  previous = time
  const appId = app?.match(/^AppID: (\d+)$/)?.[1]
  const env = {}
  let novid = 0
  for (const line of lines) {
    if (/^\d+: -novid$/.test(line)) {
      novid++
      continue
    }
    const match = line.match(/^(DLO_QA_\w+)=(.*)$/)
    assert.ok(
      match && !Object.hasOwn(env, match[1]),
      "Unexpected line or duplicate marker",
    )
    env[match[1]] = match[2]
  }
  checkLaunch(stages[i], appId, env, novid)
  console.log("Verified", stages[i], appId)
}
