import assert from "node:assert/strict"
import test from "node:test"
import { SteamDeckyStoreAdapter } from "../../src/adapters/decky/steam.ts"
import { createPreferencesStore } from "../../src/core/preferences-store.ts"
import { createLaunchOptionsSyncService } from "../../src/core/launch-options-sync-service.ts"
import { setup } from "../core-fixture.mjs"
import { settle } from "../machine-fixture.mjs"
import { resolveGame } from "./fixture.mjs"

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

for (const automatic of [false, true]) {
  test(
    "Google Chrome Flatpak preserves quoted shortcut arguments through " +
      (automatic ? "non-Steam automation" : "manual Apply and Revert"),
    async (t) => {
      const { platform, settings } = setup(t)
      const listeners = new Set()
      const writes = []
      let live = original
      const details = () => ({
        strShortcutExe: '"/usr/bin/flatpak"',
        strShortcutLaunchOptions: live,
        strLaunchOptions: "--wrong-field",
      })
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
            live = value
            queueMicrotask(() => {
              for (const notify of [...listeners]) notify(details())
            })
          },
        },
      }
      const store = new SteamDeckyStoreAdapter({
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
      } else await sync.applyManagedCommand(snapshot)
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
      await sync.revertToOriginal(snapshot)
      await settle()
      assert.deepEqual(writes, [info.COMMAND, original])
      assert.equal(snapshot.currentCommand, original)
      assert.equal(settings.actions.getAppOriginalLaunchOptions(id), "")
    },
  )
}
