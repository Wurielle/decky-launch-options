import type { PlatformAdapter, StoreAdapter } from "./adapters/index.ts"
import { createLaunchOptionsSyncService } from "./launch-options-sync-service.ts"
import { createPreferencesStore } from "./preferences-store.ts"
import {
  createSettingsService,
  type SettingsServiceOptions,
} from "./settings-service.ts"

export interface CoreOptions extends SettingsServiceOptions {
  platform: PlatformAdapter
  store: StoreAdapter
  isActive?: () => boolean
}

// Each host owns startup, settings loading and disposal.
export function createLaunchOptionsCore({
  platform,
  store,
  isActive,
  ...settingsOptions
}: CoreOptions) {
  const preferences = createPreferencesStore(platform, store.autoManageScopes)
  const settings = createSettingsService(platform, undefined, settingsOptions)
  const sync = createLaunchOptionsSyncService(
    store,
    settings,
    preferences,
    isActive,
  )
  return { platform, store, settings, preferences, sync }
}
