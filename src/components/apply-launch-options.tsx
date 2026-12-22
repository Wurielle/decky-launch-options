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
    return platformAdapter.observeInfo(() => {
      void launchOptionsSyncService
        .autoApplyIfEligible(String(appid))
        .catch((error) => {
          console.error("DLO automatic apply failed", error)
        })
    })
  }, [appid])
  return props.children
}
