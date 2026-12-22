import {
  platformAdapter,
  storeAdapter,
  launchOptionsLifecycle,
} from "./adapters/decky"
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
