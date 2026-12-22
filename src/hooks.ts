import { useStore } from "@tanstack/react-store"
import { useQuery } from "@tanstack/react-query"
import { settingsService } from "./stores"

export function useSettings() {
  const { isLoading } = useQuery(settingsService.settingsQuery)
  const settings = useStore(settingsService.store)
  return { settings, loading: isLoading, ...settingsService.actions }
}
