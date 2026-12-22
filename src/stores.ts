import { platformAdapter, storeAdapter } from "./adapters/decky"
import type { LaunchOptionSort, PreferencesState } from "./core/adapters"
import { produce } from "immer"
import { Store } from "@tanstack/react-store"

export const launchOptionSortOptions: Array<{
  data: LaunchOptionSort
  label: string
}> = [
  { data: "local-alphabetical", label: "Local - Alphabetical" },
  { data: "local-active", label: "Local - Active" },
  { data: "global-alphabetical", label: "Global - Alphabetical" },
  { data: "global-active", label: "Global - Active" },
]

const saved = platformAdapter.preferences.load()
export const settingsStore = new Store<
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
        storeAdapter.autoManageScopes.map((scope) => [
          scope.id,
          scope.defaultEnabled,
        ]),
      ),
      ...saved.autoManageByScope,
    },
  },
  { updateFn: (state) => (updater) => produce(state, updater) },
)

settingsStore.subscribe(({ currentVal }) => {
  platformAdapter.preferences.save(currentVal)
})
