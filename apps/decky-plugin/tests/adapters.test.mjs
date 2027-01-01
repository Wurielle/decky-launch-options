import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate as flush } from "node:timers/promises"
import {
  accountPreferences,
  preferences,
} from "../src/adapters/decky/preferences.ts"
import { SteamDeckyStoreAdapter } from "../src/adapters/decky/steam.ts"

const info = {
  COMMAND: "~/.dlo/run %command%",
  SHORT_SH_COMMAND_PATH: "~/.dlo/run",
  FULL_SH_COMMAND_PATH: "/home/deck/.dlo/run",
}

function subscribe(t, appId, readShortcut) {
  const snapshots = []
  let callback,
    unregistered = false
  globalThis.window = new EventTarget()
  globalThis.SteamClient = {
    Apps: {
      RegisterForAppDetails(id, listener) {
        assert.equal(id, Number(appId))
        callback = listener
        return {
          unregister: () => {
            unregistered = true
          },
        }
      },
      SetAppLaunchOptions() {},
    },
  }
  t.after(() => {
    delete globalThis.window
    delete globalThis.SteamClient
  })
  const store = new SteamDeckyStoreAdapter({
    getInfo: async () => info,
    isLauncherReady: async () => true,
    readShortcut,
  })
  const stop = store.subscribeApp(appId, (value) => snapshots.push(value))
  return { store, snapshots, callback, stop, unregistered: () => unregistered }
}

test("preferences migrate old switches independently and round-trip additional scopes", (t) => {
  const key = "decky-launch-options-settings"
  const storage = new Map()
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (name) => storage.get(name),
      setItem: (name, value) => storage.set(name, value),
    },
  })
  t.after(() => {
    if (descriptor)
      Object.defineProperty(globalThis, "localStorage", descriptor)
    else delete globalThis.localStorage
  })
  assert.deepEqual(preferences.load(), {})
  storage.set(key, JSON.stringify({ autoUpdateLaunchOptions: false }))
  assert.deepEqual(preferences.load(), { autoManageByScope: { steam: false } })
  storage.set(
    key,
    JSON.stringify({
      autoUpdateLaunchOptions: true,
      autoManageLaunchOptions: false,
      autoManageNonSteamLaunchOptions: true,
      showCommands: true,
      useHierarchy: false,
      launchOptionSort: "local-active",
      autoManageByScope: { future: true },
    }),
  )
  const migrated = preferences.load()
  assert.deepEqual(migrated, {
    showCommands: true,
    useHierarchy: false,
    launchOptionSort: "local-active",
    autoManageByScope: { steam: false, "steam-non-steam": true, future: true },
  })
  storage.set(
    key,
    JSON.stringify({
      ...JSON.parse(storage.get(key)),
      autoManageByScope: {
        steam: true,
        "steam-non-steam": false,
        future: true,
      },
    }),
  )
  const updated = preferences.load()
  assert.deepEqual(updated.autoManageByScope, {
    steam: true,
    "steam-non-steam": false,
    future: true,
  })
  preferences.save(updated)
  assert.deepEqual(preferences.load(), updated)
  const saved = JSON.parse(storage.get(key))
  assert.equal(saved.autoManageLaunchOptions, true)
  assert.equal(saved.autoManageNonSteamLaunchOptions, false)
  assert.equal(saved.autoUpdateLaunchOptions, true)

  // The legacy writer spreads the whole record, including unknown scope keys.
  storage.set(
    key,
    JSON.stringify({
      ...saved,
      autoManageLaunchOptions: false,
      autoManageNonSteamLaunchOptions: true,
    }),
  )
  const downgraded = preferences.load()
  assert.deepEqual(downgraded.autoManageByScope, {
    steam: false,
    "steam-non-steam": true,
    future: true,
  })
  preferences.save(downgraded)
  storage.set(
    key,
    JSON.stringify({
      ...JSON.parse(storage.get(key)),
      autoManageNonSteamLaunchOptions: false,
    }),
  )
  assert.deepEqual(preferences.load().autoManageByScope, {
    steam: false,
    "steam-non-steam": false,
    future: true,
  })
})

test("Decky keeps legacy opt-outs and UI choices while isolating management by Steam account", (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  let raw = JSON.stringify({
    autoUpdateLaunchOptions: false,
    autoManageNonSteamLaunchOptions: true,
  })
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => raw,
      setItem: (_, value) => {
        raw = value
      },
    },
  })
  t.after(() => {
    if (descriptor)
      Object.defineProperty(globalThis, "localStorage", descriptor)
    else delete globalThis.localStorage
  })
  let current = 42
  const first = accountPreferences(42, () => current === 42)
  const second = accountPreferences(43, () => current === 43)
  const original = first.load()
  assert.deepEqual(original.autoManageByScope, {
    steam: false,
    "steam-non-steam": true,
  })
  first.save({
    ...original,
    showCommands: true,
    defaultTab: "active",
    autoManageByScope: { steam: true, "steam-non-steam": false },
  })
  current = 43
  assert.throws(() => first.save(original), /Library changed/)
  assert.deepEqual(second.load(), {
    ...original,
    showCommands: true,
    defaultTab: "active",
  })
  second.save({ ...second.load(), useHierarchy: false })
  current = 42
  assert.deepEqual(first.load(), {
    showCommands: true,
    defaultTab: "active",
    useHierarchy: false,
    autoManageByScope: { steam: true, "steam-non-steam": false },
  })
})

test("Steam snapshots keep profile keys and distinguish exact and wrapped commands", async (t) => {
  const { store, callback, snapshots, stop } = subscribe(t, "413150")
  assert.equal(await store.getManagedCommand(), info.COMMAND)
  assert.deepEqual(
    store.autoManageScopes.map((s) => [s.id, s.defaultEnabled]),
    [
      ["steam", true],
      ["steam-non-steam", false],
    ],
  )
  callback({ strLaunchOptions: info.COMMAND })
  await flush()
  assert.deepEqual(snapshots.at(-1), {
    appId: "413150",
    profileKey: "413150",
    autoManageScopeId: "steam",
    currentCommand: info.COMMAND,
    isAuthoritative: true,
    isExactManagedCommand: true,
    status: "managed",
  })
  callback({ strLaunchOptions: "~/.dlo/run /bin/wrapper %command%" })
  await flush()
  assert.equal(snapshots.at(-1).status, "managed")
  assert.equal(snapshots.at(-1).isExactManagedCommand, false)
  callback({ strLaunchOptions: "" })
  await flush()
  assert.equal(snapshots.at(-1).status, "unmanaged")
  callback({})
  await flush()
  assert.equal(snapshots.at(-1).status, "unknown")
  assert.equal(snapshots.at(-1).isAuthoritative, false)
  stop()
})

for (const [status, scripts] of Object.entries({
  unknown: [
    'cmd=(~/.dlo/run "$@"); exec "${cmd[@]}"',
    'cmd=(/home/deck/.dlo/run "$@"); exec "${cmd[@]}"',
    'cmd=( "$HOME/.dlo/run" "$@" ); exec "${cmd[0]}" "$@"',
    'DLO=~/.dlo/run; exec "${DLO:?}" "$@"',
    'DLO=~/.dlo/run; exec "${DLO:?missing launcher}" "$@"',
    'DLO=~/.dlo/run; exec "${launcher:-${DLO}}" "$@"',
    'exec "${DLO:-$HOME/.dlo/run}" "$@"',
    'exec "${DLO:-/home/deck/.dlo/run}" "$@"',
    'exec "${DLO:-${HOME}/.dlo/run}" "$@"',
    'cd "$HOME" && exec ./.dlo/run "$@"',
    'exec ~/.dlo//run "$@"',
    'exec /home//deck/.dlo/./run "$@"',
    'echo "$(~/.dlo/run "$@")"',
  ],
  unmanaged: [
    'cmd=(~/.dlo/run "$@"); printf "%s" "${cmd[@]}"; exec "$@"',
    'cmd=( /home/deck/.dlo/run "$@" ); printf "%s" "${cmd[0]}"; exec "$@"',
    'DLO=~/.dlo/run; printf "%s" "${DLO:?}"; exec "$@"',
    'test -x "${DLO:-$HOME/.dlo/run}" && exec "$@"',
    'echo ~/.dlo//run; exec "$@"',
    'echo "$(printf "%s" ~/.dlo/run)"; exec "$@"',
    'exec "${DLO:-$HOME/.dlo/run-other}" "$@"',
  ],
})) {
  test(`Steam classifies Bash launcher references as ${status}`, async (t) => {
    const { callback, snapshots, stop } = subscribe(t, "620")
    for (const script of scripts) {
      const wrapper = `bash -c '${script}' -- %command%`
      callback({ strLaunchOptions: wrapper })
      await flush()
      assert.equal(snapshots.at(-1).status, status, wrapper)
      assert.equal(snapshots.at(-1).isExactManagedCommand, false, wrapper)
    }
    stop()
  })
}

test("the acknowledgement deadline starts at the Steam setter and stays bounded", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { store, stop } = subscribe(t, "42")
  stop()
  let deliver
  let closed = false
  SteamClient.Apps.RegisterForAppDetails = (_id, notify) => {
    deliver = notify
    return {
      unregister: () => {
        closed = true
      },
    }
  }
  const writing = store.writeAppCommandIfCurrent(
    "42",
    "",
    info.COMMAND,
    () => true,
    "steam",
  )
  t.mock.timers.tick(4950)
  deliver({ strLaunchOptions: "" })
  // Matching text from another scope is not an acknowledgement.
  deliver({
    strShortcutExe: "/bin/game",
    strShortcutLaunchOptions: info.COMMAND,
  })
  t.mock.timers.tick(4999)
  await flush()
  assert.equal(closed, false)
  t.mock.timers.tick(1)
  assert.equal(await writing, "unconfirmed")
  assert.equal(closed, true)
})

for (const shortcut of [false, true]) {
  test(`an old field echo cannot suppress a refresh after a silent write (shortcut=${shortcut})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const { store, callback, snapshots, stop } = subscribe(
      t,
      "42",
      async () => "--before",
    )
    const details = (value) =>
      shortcut
        ? { strShortcutExe: "/bin/game", strShortcutLaunchOptions: value }
        : { strLaunchOptions: value }
    callback(details("--before"))
    await flush()
    let live = "--before"
    SteamClient.Apps.RegisterForAppDetails = (_, notify) => {
      notify(details(live))
      return { unregister() {} }
    }
    const writing = store.writeAppCommandIfCurrent(
      "42",
      live,
      info.COMMAND,
      () => true,
      shortcut ? "steam-non-steam" : "steam",
    )
    callback(details(live))
    await flush()
    live = info.COMMAND
    t.mock.timers.tick(5000)
    assert.equal(await writing, "unconfirmed")
    await flush()
    assert.equal(snapshots.at(-1).status, "managed")
    assert.equal(snapshots.at(-1).isAuthoritative, true)
    callback(details("--obsolete"))
    await flush()
    assert.equal(snapshots.at(-1).currentCommand, live)
    stop()
  })
}

test("a delayed setter acknowledgement does not refresh over a newer page reply", async (t) => {
  const { store, callback, snapshots, stop } = subscribe(t, "42")
  callback({ strLaunchOptions: "--before" })
  await flush()
  let setter
  let registrations = 0
  SteamClient.Apps.RegisterForAppDetails = (_id, notify) => {
    registrations++
    setter = notify
    return { unregister() {} }
  }
  const applying = store.writeAppCommandIfCurrent(
    "42",
    "--before",
    info.COMMAND,
    () => true,
    "steam",
  )
  setter({ strLaunchOptions: "--before" })
  await flush()
  assert.equal(snapshots.at(-1).isAuthoritative, false)
  callback({ strLaunchOptions: "--later" })
  setter({ strLaunchOptions: info.COMMAND })
  assert.equal(await applying, true)
  await flush()
  assert.equal(registrations, 1)
  assert.equal(snapshots.at(-1).currentCommand, "--later")
  assert.equal(snapshots.at(-1).isAuthoritative, true)
  stop()
})

test("signed shortcut writes stay provisional until Steam confirms and later edits win", async (t) => {
  let complete
  const { store, callback, snapshots, stop, unregistered } = subscribe(
    t,
    "4294967295",
    () =>
      new Promise((resolve) => {
        complete = resolve
      }),
  )
  callback({ strShortcutExe: "/bin/game" })
  await flush()
  assert.equal(snapshots.at(-1).autoManageScopeId, "steam-non-steam")
  assert.equal(snapshots.at(-1).status, "loading")
  await store.writeAppCommand("10", "unrelated")
  await flush()
  assert.equal(snapshots.length, 1)
  await store.writeAppCommand("-1", info.COMMAND)
  complete("--stale")
  await flush()
  assert.equal(snapshots.at(-1).currentCommand, info.COMMAND)
  assert.equal(snapshots.at(-1).isAuthoritative, false)
  assert.equal(snapshots.at(-1).status, "unknown")
  callback({
    strShortcutExe: "/bin/game",
    strShortcutLaunchOptions: info.COMMAND,
  })
  await flush()
  assert.equal(snapshots.at(-1).status, "managed")
  assert.equal(snapshots.at(-1).isAuthoritative, true)
  callback({
    strShortcutExe: "/bin/game",
    strShortcutLaunchOptions: "--external",
  })
  await flush()
  assert.equal(snapshots.at(-1).currentCommand, "--external")
  assert.equal(snapshots.at(-1).status, "unmanaged")
  stop()
  assert.ok(unregistered())
  await store.writeAppCommand("-1", "late")
  await flush()
  assert.equal(snapshots.length, 4)
})

test("shortcut reads discard stale responses and keep fallback text non-authoritative", async (t) => {
  const reads = []
  const { callback, snapshots, stop } = subscribe(
    t,
    "42",
    () => new Promise((resolve) => reads.push(resolve)),
  )
  const details = { strShortcutExe: "/bin/game", strLaunchOptions: "fallback" }
  callback(details)
  callback(details)
  reads[1]("--new")
  reads[0]("--old")
  await flush()
  assert.equal(snapshots.at(-1).currentCommand, "--new")
  assert.equal(snapshots.at(-1).isAuthoritative, false)
  assert.equal(snapshots.at(-1).status, "unknown")
  callback(details)
  reads[2](null)
  await flush()
  assert.equal(snapshots.at(-1).currentCommand, "fallback")
  assert.equal(snapshots.at(-1).isAuthoritative, false)
  assert.equal(snapshots.at(-1).status, "unknown")
  callback(details)
  const count = snapshots.length
  stop()
  reads[3]("--late")
  await flush()
  assert.equal(snapshots.length, count)
})

test("a shortcut file cannot authorize edits and late file reads cannot replace live details", async (t) => {
  const pending = Promise.withResolvers()
  const { callback, snapshots, stop } = subscribe(
    t,
    "42",
    () => pending.promise,
  )
  const details = { strShortcutExe: "/bin/game" }
  callback(details)
  callback({ ...details, strShortcutLaunchOptions: "--live" })
  pending.resolve(info.COMMAND)
  await flush()
  assert.equal(snapshots.at(-1).currentCommand, "--live")
  assert.equal(snapshots.at(-1).isAuthoritative, true)
  assert.equal(snapshots.at(-1).status, "unmanaged")
  callback(details)
  await flush()
  assert.equal(snapshots.at(-1).currentCommand, info.COMMAND)
  assert.equal(snapshots.at(-1).isAuthoritative, false)
  assert.equal(snapshots.at(-1).isExactManagedCommand, false)
  assert.equal(snapshots.at(-1).status, "unknown")
  stop()
})

test("repeated live shortcut callbacks and fresh reads agree when VDF fails", async (t) => {
  let file = null
  const { callback, snapshots, store, stop } = subscribe(
    t,
    "42",
    async () => file,
  )
  const details = {
    strShortcutExe: "/bin/game",
    strShortcutLaunchOptions: "--live",
  }
  for (let i = 0; i < 2; i++) {
    callback(details)
    await flush()
    assert.equal(snapshots.at(-1).currentCommand, "--live")
    assert.equal(snapshots.at(-1).status, "unknown")
    assert.equal(snapshots.at(-1).isAuthoritative, false)
  }
  SteamClient.Apps.RegisterForAppDetails = (_id, notify) => {
    notify(details)
    return { unregister() {} }
  }
  const fresh = []
  const unsubscribe = store.subscribeApp("42", (s) => fresh.push(s))
  await flush()
  assert.deepEqual(fresh.at(-1), snapshots.at(-1))
  unsubscribe()
  file = "--older"
  callback(details)
  await flush()
  assert.equal(snapshots.at(-1).status, "unmanaged")
  assert.equal(snapshots.at(-1).currentCommand, "--live")
  stop()
})
