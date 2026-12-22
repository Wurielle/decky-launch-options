import { useEffect, useState } from "react"
import { storeAdapter } from "../../../adapters/decky"
import type { StoreAppSnapshot } from "../../../core/adapters"

export function useAppLaunchOptionsState(appId: string) {
  const [snapshot, setSnapshot] = useState<StoreAppSnapshot>()
  useEffect(() => {
    setSnapshot(undefined)
    return storeAdapter.subscribeApp(appId, setSnapshot)
  }, [appId])

  return snapshot?.appId === appId ? snapshot : undefined
}
