import assert from "node:assert/strict"

import { createSettingsService } from "../src/core/settings-service.ts"
import { createPreferencesStore } from "../src/core/preferences-store.ts"
import { createLaunchOptionsSyncService } from "../src/core/launch-options-sync-service.ts"

export const appId = "game-one"
export const profileKey = "library:game-one"

export function setup(t) {
  const events = []
  const platform = {
    data: { envVariableMerges: [] },
    async loadSettings() {
      return structuredClone(this.data)
    },
    async saveSettings(data) {
      events.push("save")
      this.data = structuredClone(data)
    },
    subscribeExternalChanges(callback) {
      this.changed = callback
      return () => {
        delete this.changed
      }
    },
    formatExecutablePath: (path) => path,
    backups: [],
    async listBackups(key) {
      return this.backups.filter((item) => item.key === key)
    },
    async saveBackup(key, command) {
      events.push("backup")
      this.backups.push({
        key,
        command,
        id: String(this.nextId++),
        date: "2026-01-01",
      })
    },
    async deleteBackup(key, id) {
      this.backups = this.backups.filter(
        (item) => item.key !== key || item.id !== id,
      )
    },
    async deleteAllBackups(key) {
      this.backups = this.backups.filter((item) => item.key !== key)
    },
    nextId: 1,
    preferences: {
      load: () => ({ autoManageByScope: { other: false }, showCommands: true }),
      save(state) {
        this.saved = structuredClone(state)
      },
    },
  }
  const listeners = new Set()
  const store = {
    id: "library",
    label: "Library",
    capabilities: {
      autoManage: true,
      manualApply: true,
      revert: true,
      reset: true,
      backups: true,
      originalLaunchOptions: true,
      overrideCommand: true,
      copyCommand: true,
      listApps: false,
    },
    autoManageScopes: [
      { id: "games", label: "Games", defaultEnabled: true },
      { id: "other", label: "Other", defaultEnabled: true },
    ],
    toProfileKey: (id) => "library:" + id,
    getManagedCommand: async () => "launcher",
    isLauncherReady: async () => true,
    command: "--custom",
    get subscriptions() {
      return listeners.size
    },
    emit(changes = {}) {
      for (const notify of listeners) notify({ ...this.snapshot(), ...changes })
    },
    snapshot() {
      const managed = this.command.startsWith("launcher")
      return {
        appId,
        profileKey,
        autoManageScopeId: "games",
        currentCommand: this.command,
        isAuthoritative: true,
        status: managed ? "managed" : "unmanaged",
        isExactManagedCommand: this.command === "launcher",
      }
    },
    subscribeApp(id, notify) {
      assert.equal(id, appId)
      listeners.add(notify)
      notify(this.snapshot())
      return () => {
        listeners.delete(notify)
      }
    },
    async writeAppCommand(id, command) {
      assert.equal(id, appId)
      events.push("write")
      this.command = command
    },
  }
  const preferences = createPreferencesStore(platform, store.autoManageScopes)
  const settings = createSettingsService(platform)
  t.after(() => settings.dispose())
  const sync = createLaunchOptionsSyncService(store, settings, preferences)
  return { platform, store, settings, preferences, sync, events }
}
