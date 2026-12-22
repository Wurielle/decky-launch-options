import {
  QueryClient,
  queryOptions,
  useMutation,
  useQuery,
} from "@tanstack/react-query"
import { platformAdapter } from "../adapters/decky"
import { Settings } from "../shared"
import { normalizeSettings } from "../utils/settings"

export const queryClient = new QueryClient()

export const keys = {
  settings: () => ["settings"],
  info: () => ["info"],
  originalLaunchOptionsBackups: (appid: string) => [
    "original-launch-options-backups",
    appid,
  ],
}

export const getInfoQueryOptions = queryOptions({
  queryKey: keys.info(),
  queryFn() {
    return platformAdapter.getInfo()
  },
  staleTime: Infinity,
  gcTime: Infinity,
})

export const useGetInfoQuery = () => useQuery(getInfoQueryOptions)

export const getSettingsQueryOptions = queryOptions({
  queryKey: keys.settings(),
  queryFn() {
    return platformAdapter.loadSettings().then(normalizeSettings)
  },
})

export const useGetSettingsQuery = () => useQuery(getSettingsQueryOptions)

function publishSettings(settings: Settings) {
  // Unload must see saved originals immediately, before the refetch finishes.
  queryClient.setQueryData(keys.settings(), settings)
  queryClient.refetchQueries({
    queryKey: keys.settings(),
  })
}

export async function saveSettings(settings: Settings) {
  await platformAdapter.saveSettings(settings)
  publishSettings(settings)
}

export const useSetSettingsMutation = () =>
  useMutation<void, Error, Settings>({
    mutationFn(data) {
      return platformAdapter.saveSettings(data)
    },
    onSuccess(_, settings) {
      publishSettings(settings)
    },
  })

export const useBackupOriginalLaunchOptionsMutation = () =>
  useMutation<void, Error, { appid: string; command: string }>({
    mutationFn(data) {
      return platformAdapter.saveBackup(data.appid, data.command)
    },
  })

export const useGetOriginalLaunchOptionsBackupsQuery = (appid: string) =>
  useQuery({
    queryKey: keys.originalLaunchOptionsBackups(appid),
    queryFn() {
      return platformAdapter.listBackups(appid)
    },
  })

export const useDeleteOriginalLaunchOptionsBackupMutation = () =>
  useMutation<void, Error, { appid: string; backupId: string }>({
    mutationFn(data) {
      return platformAdapter.deleteBackup(data.appid, data.backupId)
    },
    onSuccess(_, data) {
      queryClient.invalidateQueries({
        queryKey: keys.originalLaunchOptionsBackups(data.appid),
      })
    },
  })

export const useDeleteOriginalLaunchOptionsBackupsMutation = () =>
  useMutation<void, Error, { appid: string }>({
    mutationFn(data) {
      return platformAdapter.deleteAllBackups(data.appid)
    },
    onSuccess(_, data) {
      queryClient.invalidateQueries({
        queryKey: keys.originalLaunchOptionsBackups(data.appid),
      })
    },
  })
