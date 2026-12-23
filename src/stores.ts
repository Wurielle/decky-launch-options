import {
  platformAdapter,
  storeAdapter,
  launchOptionsLifecycle,
} from "./adapters/decky"
import { createPresetPersistence } from "./queries/preset-persistence"
import { createPreferencesStore } from "./core/preferences-store"
import {
  createSettingsService,
  type SettingsWriteFence,
} from "./core/settings-service"
import { createLaunchOptionsSyncService } from "./core/launch-options-sync-service"

export const preferencesStore = createPreferencesStore(
  platformAdapter,
  storeAdapter.autoManageScopes,
)
// Decky replaces the entire bundle on reload, including the adapter and all
// module-level state. The same window owns the file across those lifetimes.
const host = window as Window & { dloSettingsWrites?: SettingsWriteFence }
export const settingsService = createSettingsService(
  platformAdapter,
  undefined,
  {
    fence: (host.dloSettingsWrites ??= {}),
    onSubscriberError: (error) =>
      console.error("DLO settings listener failed", error),
  },
)
export const presetPersistence = createPresetPersistence(
  settingsService.queryClient,
)
export const launchOptionsSyncService = createLaunchOptionsSyncService(
  storeAdapter,
  settingsService,
  preferencesStore,
  () => launchOptionsLifecycle.active,
)
