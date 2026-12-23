import assert from "node:assert/strict"
import test from "node:test"
import { createPreferencesStore } from "../src/core/preferences-store.ts"
import { preferences } from "../src/adapters/decky/preferences.ts"

test("malformed persisted switches cannot opt an app into automatic management", (t) => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  let raw
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => raw },
  })
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, "localStorage", prior)
    else delete globalThis.localStorage
  })
  for (raw of [
    "{",
    "null",
    "[]",
    '{"autoManageByScope":{"steam":"false"},"launchOptionSort":1}',
    '{"autoManageLaunchOptions":"false"}',
  ]) {
    const store = createPreferencesStore({ preferences }, [
      { id: "steam", defaultEnabled: true },
    ])
    assert.equal(store.state.autoManageByScope.steam, false)
    assert.equal(store.state.launchOptionSort, "global-active")
  }
})

test("unreadable preferences disable automatic writes and failed saves never publish", () => {
  const prefs = createPreferencesStore(
    {
      preferences: {
        load() {
          throw new SyntaxError("invalid JSON")
        },
        save() {
          throw new Error("quota")
        },
      },
    },
    [{ id: "store", defaultEnabled: true }],
  )
  const original = prefs.state
  assert.equal(original.autoManageByScope.store, false)
  let changes = 0
  prefs.subscribe(() => changes++)
  assert.throws(
    () =>
      prefs.setState((draft) => {
        draft.autoManageByScope.store = true
      }),
    /quota/,
  )
  assert.equal(prefs.state, original)
  assert.equal(changes, 0)
})
