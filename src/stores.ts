import {
  platformAdapter,
  storeAdapter,
  launchOptionsLifecycle,
} from "./adapters/decky"
import type { LaunchOptionSort } from "./core/adapters"
import { createPreferencesStore } from "./core/preferences-store"
import { createSettingsService } from "./core/settings-service"
import { createLaunchOptionsSyncService } from "./core/launch-options-sync-service"

export const preferencesStore = createPreferencesStore(
  platformAdapter,
  storeAdapter.autoManageScopes,
)
export const settingsService = createSettingsService(platformAdapter)
export const launchOptionsSyncService = createLaunchOptionsSyncService(
  storeAdapter,
  settingsService,
  preferencesStore,
  () => launchOptionsLifecycle.active,
)

export const launchOptionSortOptions: Array<{
  data: LaunchOptionSort
  label: string
}> = [
  { data: "local-alphabetical", label: "Local - Alphabetical" },
  { data: "local-active", label: "Local - Active" },
  { data: "global-alphabetical", label: "Global - Alphabetical" },
  { data: "global-active", label: "Global - Active" },
]
