import assert from "node:assert/strict"

export const portal = "400"
export const hollow = "367520"
export const marker = "DLO_QA_ORIG=portal %command%"

const defaults = { QUALITY: "default", RATE: "60", OVERLAY: "off" }
const handheld = {
  ...defaults,
  ORIG: "portal",
  OVERLAY: "on",
  SENSORS: "cpu,gpu",
}

// Use the same expectations for the dry resolver and actual Deck logs.
export const stages = {
  setup: [portal, handheld, 1],
  control: [hollow, { ...defaults, 30: "enabled" }, 0],
  corrected: [portal, handheld, 1],
  renamed: [
    portal,
    { ...defaults, ORIG: "portal", QUALITY: "low", SENSORS: "gpu,cpu" },
    0,
  ],
  independent: [hollow, defaults, 0],
  preset: [portal, { ...handheld, PRESET: "portal" }, 1],
}

export function checkLaunch(stage, appId, env, novid) {
  assert.ok(Object.hasOwn(stages, stage), "Unknown launch stage")
  const [expectedId, markers, count] = stages[stage]
  assert.equal(appId, expectedId, stage + " game")
  assert.equal(novid, count, stage + " intro arguments")
  const actual = Object.fromEntries(
    Object.entries(env).filter(([name]) => name.startsWith("DLO_QA_")),
  )
  const expected = Object.fromEntries(
    Object.entries(markers).map(([name, value]) => ["DLO_QA_" + name, value]),
  )
  assert.deepEqual(actual, expected, stage + " markers")
}
