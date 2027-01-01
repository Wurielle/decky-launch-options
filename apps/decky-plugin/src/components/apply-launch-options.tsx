import { toaster } from "@decky/api"
import { useParams } from "@decky/ui"
import { PropsWithChildren, useEffect } from "react"
import type { PluginServices } from "../stores"

export function ApplyLaunchOptions(
  props: PropsWithChildren & { appid?: number; services: PluginServices },
) {
  const { services } = props
  const {
    sync: launchOptionsSyncService,
    platform: platformAdapter,
    lifecycle,
  } = services
  const route = useParams<{ appid: string }>()
  const appid = props.appid ?? route.appid

  useEffect(() => {
    if (!appid || !lifecycle.active) return
    const id = String(appid)
    const original = launchOptionsSyncService.watchOriginal(id)
    let started = false
    const stopMetadata = platformAdapter.observeInfo(() => {
      if (!lifecycle.active) return
      started = true
      void launchOptionsSyncService
        .autoApplyIfEligible(id, undefined, original.unchanged)
        .finally(original.stop)
        .catch((error) => {
          if (!lifecycle.active) return
          toaster.toast({
            title: "Failed to apply DLO command",
            body: error instanceof Error ? error.message : String(error),
            duration: 5000,
            critical: true,
          })
        })
    })
    return () => {
      stopMetadata?.()
      // Leaving a menu does not cancel an Apply already queued for the game.
      if (!started) original.stop()
    }
  }, [appid, services])
  return props.children
}
