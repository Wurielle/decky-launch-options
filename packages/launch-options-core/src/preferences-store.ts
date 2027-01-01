import type {
  PlatformAdapter,
  PreferencesState,
  StoreAutoManageScope,
} from "./adapters/index.ts"
import { produce } from "immer"
import { Store } from "@tanstack/store"

export function createPreferencesStore(
  platform: Pick<PlatformAdapter, "preferences">,
  scopes: readonly StoreAutoManageScope[],
) {
  function read(): PreferencesState {
    let saved: Partial<PreferencesState>
    try {
      saved = platform.preferences.load()
    } catch {
      // A storage error must not silently opt users into automatic Steam edits.
      saved = {
        autoManageByScope: Object.fromEntries(
          scopes.map(({ id }) => [id, false]),
        ),
      }
    }
    return {
      useHierarchy: true,
      showCommands: false,
      launchOptionSort: "global-active",
      ...saved,
      defaultTab: saved.defaultTab === "active" ? "active" : "local",
      autoManageByScope: {
        ...Object.fromEntries(
          scopes.map((scope) => [scope.id, scope.defaultEnabled]),
        ),
        ...saved.autoManageByScope,
      },
    }
  }
  const preferencesStore = new Store<
    PreferencesState,
    (state: PreferencesState) => void
  >(read(), {
    updateFn: (state) => (updater) => {
      if (updater === read) return read()
      const next = produce(state, updater)
      // Publish only after synchronous storage accepts the change.
      if (next !== state) platform.preferences.save(next)
      return next
    },
  })

  return Object.assign(preferencesStore, {
    reload: () => preferencesStore.setState(read),
  })
}

export type PreferencesStore = ReturnType<typeof createPreferencesStore>
