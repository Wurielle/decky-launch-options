import {
  platformAdapter,
  storeAdapter,
  launchOptionsLifecycle,
} from "./adapters/decky"
import { createPresetPersistence } from "./queries/preset-persistence"
import { createLaunchOptionsCore } from "launch-options-core"
import type { SettingsWriteFence } from "launch-options-core/settings-service"

// Decky replaces the entire bundle on reload, including the adapter and all
// module-level state. The same window owns the file across those lifetimes.
const host = window as Window & { dloSettingsWrites?: SettingsWriteFence }
export const {
  preferences: preferencesStore,
  settings: settingsService,
  sync: launchOptionsSyncService,
} = createLaunchOptionsCore({
  platform: platformAdapter,
  store: storeAdapter,
  isActive: () => launchOptionsLifecycle.active,
  fence: (host.dloSettingsWrites ??= {}),
  onSubscriberError: (error) =>
    console.error("DLO settings listener failed", error),
})

export const presetPersistence = createPresetPersistence(
  settingsService.queryClient,
)
