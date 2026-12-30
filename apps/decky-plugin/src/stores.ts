import {
  platformAdapter,
  storeAdapter,
  launchOptionsLifecycle,
} from "./adapters/decky"
import { createLaunchOptionsCore } from "launch-options-core"
import type { SettingsWriteFence } from "launch-options-core/settings-service"

// Decky replaces the entire bundle on reload, including the adapter and all
// module-level state. The same window owns the file across those lifetimes.
const host = window as Window & {
  dloSettingsWritesByAccount?: Record<string, SettingsWriteFence>
}
const fences = (host.dloSettingsWritesByAccount ??= {})
const key = "steam." + (platformAdapter.account ?? "legacy")
const fence = platformAdapter.awaitingLogin ? {} : (fences[key] ??= {})
export const {
  preferences: preferencesStore,
  settings: settingsService,
  sync: launchOptionsSyncService,
} = createLaunchOptionsCore({
  platform: platformAdapter,
  store: storeAdapter,
  isActive: () =>
    launchOptionsLifecycle.active && launchOptionsLifecycle.isCurrent(),
  fence,
  onSubscriberError: (error) =>
    console.error("DLO settings listener failed", error),
})

platformAdapter.onSignIn = (account) => {
  if (!launchOptionsLifecycle.active)
    throw new Error("Decky Launch Options is unloading")
  const id = "steam." + account
  const previous = fences[id]
  if (previous?.pending || previous?.recovery)
    throw new Error(
      "Previous settings write is still pending. Settings are read-only.",
    )
  fences[id] = fence
  preferencesStore.reload()
}
