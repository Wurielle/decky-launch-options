import assert from "node:assert/strict"
import test from "node:test"
import { createPreferencesStore } from "launch-options-core/preferences-store"
import { preferences } from "../src/adapters/decky/preferences.ts"
import { appId, setup } from "launch-options-core/testing/core"
import { startMachine, settle } from "launch-options-core/testing/machine"
import {
  appLaunchOptionsMachine,
  connect,
} from "launch-options-core/machines/app-launch-options"

test("invalid saved sorting falls back without losing valid display or management choices", async (t) => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  let sort
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () =>
        JSON.stringify({
          autoManageLaunchOptions: false,
          showCommands: true,
          launchOptionSort: sort,
        }),
    },
  })
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, "localStorage", prior)
    else delete globalThis.localStorage
  })
  const fixture = setup(t)
  await fixture.settings.load()
  for (sort of [
    null,
    42,
    "global-unsupported",
    "local-alphabetical",
    "local-active",
    "global-alphabetical",
    "global-active",
  ]) {
    const prefs = createPreferencesStore({ preferences }, [
      { id: "steam", defaultEnabled: true },
    ])
    assert.equal(prefs.state.autoManageByScope.steam, false)
    assert.equal(prefs.state.showCommands, true)
    assert.equal(
      prefs.state.launchOptionSort,
      typeof sort === "string" && sort !== "global-unsupported"
        ? sort
        : "global-active",
    )
    const { api, actor } = startMachine(t, appLaunchOptionsMachine, connect, {
      ...fixture,
      preferences: prefs,
      appId,
    })
    await settle()
    assert.doesNotThrow(api)
    actor.stop()
  }
})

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
