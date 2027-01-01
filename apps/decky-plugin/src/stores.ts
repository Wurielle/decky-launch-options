import { createPresetPersistence } from "./queries/preset-persistence"
import { createDeckyAdapters } from "./adapters/decky"
import { createLaunchOptionsCore } from "launch-options-core"
import type { SettingsWriteFence } from "launch-options-core/settings-service"

// The window owns the file across both module replacements and factory reloads.
const host = window as Window & {
  dloSettingsWritesByAccount?: Record<string, SettingsWriteFence>
}
const fences = (host.dloSettingsWritesByAccount ??= {})

export function createPluginServices() {
  const { platformAdapter, storeAdapter } = createDeckyAdapters(onSignIn)
  const { lifecycle } = storeAdapter
  const key = "steam." + (platformAdapter.account ?? "legacy")
  const fence = platformAdapter.awaitingLogin ? {} : (fences[key] ??= {})
  const core = createLaunchOptionsCore({
    platform: platformAdapter,
    store: storeAdapter,
    isActive: () => lifecycle.active && lifecycle.isCurrent(),
    fence,
    onSubscriberError: (error) =>
      console.error("DLO settings listener failed", error),
  })

  function onSignIn(account: number) {
    if (!lifecycle.active) throw new Error("Decky Launch Options is unloading")
    const id = "steam." + account
    const previous = fences[id]
    if (previous?.pending || previous?.recovery)
      throw new Error(
        "Previous settings write is still pending. Settings are read-only.",
      )
    fences[id] = fence
    core.preferences.reload()
  }
  return {
    ...core,
    presetPersistence: createPresetPersistence(core.settings.queryClient),
    platform: platformAdapter,
    store: storeAdapter,
    lifecycle,
  }
}
export type PluginServices = ReturnType<typeof createPluginServices>
