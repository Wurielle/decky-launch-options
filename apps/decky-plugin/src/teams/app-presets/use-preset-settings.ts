import { useStore } from "@tanstack/react-store"
import { usePlugin } from "../../components/plugin-provider"
import { createPresetActions } from "./actions"

export function usePresetSettings() {
  const { settings, store, loading, onNotify } = usePlugin()
  return {
    settings: useStore(settings.store),
    loading,
    onNotify,
    queryClient: settings.queryClient,
    toProfileKey: (id: string) => store.toProfileKey(id),
    ...createPresetActions(settings.update, store),
  }
}
