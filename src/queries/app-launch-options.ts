import { useMutation } from "@tanstack/react-query"
import { launchOptionsSyncService } from "../stores"

export const useSetDloLaunchOptionsMutation = () =>
  useMutation({ mutationFn: launchOptionsSyncService.applyManagedCommand })

export const useApplyLaunchOptionsMutation = () =>
  useMutation({ mutationFn: launchOptionsSyncService.autoApplyIfEligible })
