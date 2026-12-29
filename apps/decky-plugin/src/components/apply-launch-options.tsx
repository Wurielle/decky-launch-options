import { toaster } from "@decky/api"
import { useParams } from "@decky/ui"
import { PropsWithChildren, useEffect } from "react"
import { platformAdapter } from "../adapters/decky"
import { launchOptionsSyncService } from "../stores"

export function ApplyLaunchOptions(
  props: PropsWithChildren & { appid?: number },
) {
  const route = useParams<{ appid: string }>()
  const appid = props.appid ?? route.appid

  useEffect(() => {
    if (!appid) return
    const id = String(appid)
    const original = launchOptionsSyncService.watchOriginal(id)
    let started = false
    const stopMetadata = platformAdapter.observeInfo(() => {
      started = true
      void launchOptionsSyncService
        .autoApplyIfEligible(id, undefined, original.unchanged)
        .finally(original.stop)
        .catch((error) => {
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
  }, [appid])
  return props.children
}
