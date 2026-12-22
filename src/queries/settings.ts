import { queryOptions, useMutation, useQuery } from "@tanstack/react-query"
import { platformAdapter } from "../adapters/decky"
import { settingsService } from "../stores"

export const { queryClient } = settingsService
export const getInfoQueryOptions = queryOptions({
  queryKey: ["info"],
  queryFn: () => platformAdapter.getInfo(),
  staleTime: Infinity,
  gcTime: Infinity,
})

export const useGetInfoQuery = () => useQuery(getInfoQueryOptions)

export const useBackupOriginalLaunchOptionsMutation = () =>
  useMutation({
    mutationFn: ({ appid, command }: { appid: string; command: string }) =>
      settingsService.saveBackup(appid, command),
  })

export const useGetOriginalLaunchOptionsBackupsQuery = (appid: string) =>
  useQuery(settingsService.backupsQuery(appid))

export const useDeleteOriginalLaunchOptionsBackupMutation = () =>
  useMutation({
    mutationFn: ({ appid, backupId }: { appid: string; backupId: string }) =>
      settingsService.deleteBackup(appid, backupId),
  })

export const useDeleteOriginalLaunchOptionsBackupsMutation = () =>
  useMutation({
    mutationFn: ({ appid }: { appid: string }) =>
      settingsService.deleteAllBackups(appid),
  })
