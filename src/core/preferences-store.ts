import type {
  PlatformAdapter,
  PreferencesState,
  StoreAutoManageScope,
} from "./adapters/index.ts"
import { produce } from "immer"
import { Store } from "@tanstack/store"

export function createPreferencesStore(
  platform: PlatformAdapter,
  scopes: readonly StoreAutoManageScope[],
) {
  const saved = platform.preferences.load()
  const preferencesStore = new Store<
    PreferencesState,
    (state: PreferencesState) => void
  >(
    {
      useHierarchy: true,
      showCommands: false,
      launchOptionSort: "global-active",
      ...saved,
      autoManageByScope: {
        ...Object.fromEntries(
          scopes.map((scope) => [scope.id, scope.defaultEnabled]),
        ),
        ...saved.autoManageByScope,
      },
    },
    { updateFn: (state) => (updater) => produce(state, updater) },
  )

  preferencesStore.subscribe(({ currentVal }) => {
    platform.preferences.save(currentVal)
  })
  return preferencesStore
}

export type PreferencesStore = ReturnType<typeof createPreferencesStore>
