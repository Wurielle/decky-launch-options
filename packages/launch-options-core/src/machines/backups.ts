import { QueryObserver, type QueryObserverResult } from "@tanstack/query-core"
import { createMachine, type Service } from "@zag-js/core"
import type {
  Notification,
  OriginalLaunchOptionsBackup as Backup,
  PlatformAdapter,
  StoreCapabilities,
} from "../adapters/index.ts"
import { copyCommand } from "../clipboard.ts"
import type { SettingsService } from "../settings-service.ts"
import {
  type ConfirmationEvent,
  connectConfirmation,
  matchesConfirmation,
} from "./confirmation.ts"
import { createProfileActions } from "../settings/profile-actions.ts"

interface BackupsSchema {
  props: {
    settings: SettingsService
    platform: PlatformAdapter
    capabilities: StoreCapabilities
    profileKey: string
    inlineLoadError?: boolean
    onNotify?: (notification: Notification) => void
    onRestored?: () => void
  }
  state: "loading" | "ready" | "confirmingDelete" | "restoring"
  context: {
    backups: Backup[]
    loadError: string | null
    pending: Backup | null
    confirmationId: number
    restoreId: number
  }
  event:
    | { type: "BACKUPS_UPDATED"; backups: Backup[]; error: Error | null }
    | { type: "RELOAD" }
    | { type: "RESTORE"; backupId: string; reviewed?: Backup }
    | { type: "RESTORE_FINISHED"; restored: boolean }
    | { type: "LATE_RESTORE"; restoreId: number }
    | { type: "COPY"; backupId: string; reviewed?: Backup }
    | { type: "REQUEST_DELETE"; backupId: string; reviewed?: Backup }
    | ConfirmationEvent
  action:
    | "updateBackups"
    | "reload"
    | "select"
    | "clear"
    | "restoreOrCopy"
    | "finishRestore"
    | "deleteBackup"
  effect: "observeBackups"
  guard: "hasBackup"
}

function sameBackup(row: Backup, reviewed: Backup | null) {
  return (
    !!reviewed &&
    row.id === reviewed.id &&
    row.date === reviewed.date &&
    row.command === reviewed.command
  )
}

function isCurrent(
  settings: SettingsService,
  profileKey: string,
  reviewed: Backup,
) {
  const { queryKey } = settings.backupsQuery(profileKey)
  return (
    !settings.isBackupDeleting(profileKey, reviewed.id) &&
    !!settings.queryClient
      .getQueryData<Backup[]>(queryKey)
      ?.some((row) => sameBackup(row, reviewed))
  )
}

function failure(title: string, error: unknown): Notification {
  return {
    tone: "error",
    title,
    body: error instanceof Error ? error.message : String(error),
  }
}

export const backupsMachine = createMachine<BackupsSchema>({
  initialState: () => "loading",
  context: ({ bindable }) => ({
    confirmationId: bindable(() => ({ defaultValue: 0 })),
    restoreId: bindable(() => ({ defaultValue: 0, sync: true })),
    backups: bindable<Backup[]>(() => ({ defaultValue: [] })),
    loadError: bindable<string | null>(() => ({ defaultValue: null })),
    pending: bindable<Backup | null>(() => ({ defaultValue: null })),
  }),
  effects: ["observeBackups"],
  on: {
    BACKUPS_UPDATED: [
      {
        guard: ({ state }) => state.matches("restoring"),
        actions: ["updateBackups"],
      },
      {
        // A refresh can remove the backup while the confirmation is open.
        guard: ({ context, event }) =>
          event.type === "BACKUPS_UPDATED" &&
          event.backups.some((backup) =>
            sameBackup(backup, context.get("pending")),
          ),
        actions: ["updateBackups"],
      },
      { target: "ready", actions: ["updateBackups"] },
    ],
  },
  states: {
    loading: {},
    ready: {
      entry: ["clear"],
      on: {
        RELOAD: {
          guard: ({ context }) => context.get("loadError") !== null,
          target: "loading",
          actions: ["reload"],
        },
        LATE_RESTORE: {
          guard: ({ context, event }) =>
            event.restoreId === context.get("restoreId"),
          actions: ["finishRestore"],
        },
        RESTORE: {
          guard: "hasBackup",
          target: "restoring",
          actions: ["restoreOrCopy"],
        },
        COPY: { guard: "hasBackup", actions: ["restoreOrCopy"] },
        REQUEST_DELETE: {
          guard: "hasBackup",
          target: "confirmingDelete",
          actions: ["select"],
        },
      },
    },
    restoring: {
      on: {
        RESTORE_FINISHED: { target: "ready", actions: ["finishRestore"] },
      },
    },
    confirmingDelete: {
      on: {
        CONFIRM: {
          guard: matchesConfirmation,
          target: "ready",
          actions: ["deleteBackup"],
        },
        CANCEL: { guard: matchesConfirmation, target: "ready" },
      },
    },
  },
  implementations: {
    guards: {
      hasBackup: ({ context, event, prop }) => {
        const capabilities = prop("capabilities")
        if (
          !capabilities.backups ||
          (event.type === "RESTORE" && !capabilities.originalLaunchOptions) ||
          (event.type === "COPY" && !capabilities.copyCommand) ||
          !("backupId" in event)
        )
          return false
        // A queued action can run before BACKUPS_UPDATED has retired a row.
        const row = context
          .get("backups")
          .find((item) => item.id === event.backupId)
        return (
          !!row &&
          (!event.reviewed || sameBackup(row, event.reviewed)) &&
          isCurrent(prop("settings"), prop("profileKey"), row)
        )
      },
    },
    effects: {
      observeBackups({ prop, send }) {
        if (!prop("capabilities").backups) {
          send({ type: "BACKUPS_UPDATED", backups: [], error: null })
          return () => {}
        }
        const settings = prop("settings")
        const observer = new QueryObserver(settings.queryClient, {
          ...settings.backupsQuery(prop("profileKey")),
          retry: false,
          refetchOnMount: "always",
          notifyOnChangeProps: ["data", "error", "status", "fetchStatus"],
        })
        let visible: Backup[] = []
        const update = (result: QueryObserverResult<Backup[]>) => {
          if (result.isPending || !result.isFetchedAfterMount) return
          if (result.isFetching) {
            // A second delete can retire more rows during verification.
            // Never introduce cached rows into a newly opened list.
            const remaining = visible.filter((row) =>
              result.data?.some((item) => sameBackup(item, row)),
            )
            if (remaining.length === visible.length) return
            visible = remaining
          } else {
            visible = result.isSuccess
              ? result.data.filter(
                  ({ id }) =>
                    !settings.isBackupDeleting(prop("profileKey"), id),
                )
              : []
          }
          send({
            type: "BACKUPS_UPDATED",
            backups: visible,
            error: result.error,
          })
        }
        // A closed list may have stale rows or an old error. Wait for the
        // opening read even when the new data is structurally identical.
        const query = observer.getCurrentQuery()
        if (
          !query.getObserversCount() &&
          query.state.fetchStatus === "fetching"
        )
          void query.cancel({ silent: true })
        return observer.subscribe(update)
      },
    },
    actions: {
      reload({ prop }) {
        const settings = prop("settings")
        const { queryKey } = settings.backupsQuery(prop("profileKey"))
        void settings.queryClient.refetchQueries(
          { queryKey, exact: true },
          { cancelRefetch: false },
        )
      },
      updateBackups({ context, event, prop }) {
        if (event.type !== "BACKUPS_UPDATED") return
        context.set("backups", event.backups)
        const notice = event.error
          ? failure("Failed to load backups", event.error)
          : null
        context.set(
          "loadError",
          notice ? `${notice.title}. ${notice.body}` : null,
        )
        if (notice && !prop("inlineLoadError")) prop("onNotify")?.(notice)
      },
      select({ context, event }) {
        context.set("confirmationId", (id) => id + 1)
        if (event.type === "REQUEST_DELETE") {
          const row = context
            .get("backups")
            .find((item) => item.id === event.backupId)
          if (row) context.set("pending", { ...row })
        }
      },
      clear({ context }) {
        context.set("pending", null)
      },
      async restoreOrCopy({ context, event, prop, send }) {
        if (event.type !== "COPY" && event.type !== "RESTORE") return
        const backup = context
          .get("backups")
          .find((item) => item.id === event.backupId)
        if (!backup) return
        const { command } = backup
        const body = command || "(empty)"
        // The plugin owns feedback even after the list closes. Only a live
        // actor may dismiss its own modal, and never during another dialog.
        const notify = prop("onNotify")
        if (event.type === "RESTORE") {
          const settings = prop("settings")
          const restoreId = context.get("restoreId") + 1
          context.set("restoreId", restoreId)
          const success = {
            tone: "success",
            title: "Backup restored",
            body,
          } as const
          const actions = createProfileActions(
            () => settings.store.state,
            async (recipe) => {
              try {
                await settings.update(recipe)
              } catch (error) {
                if (!settings.isActive()) return
                const restored = !!settings.committedSettings(error)
                const late = settings.lateCommit(error)
                send({ type: "RESTORE_FINISHED", restored })
                notify?.(
                  failure(
                    restored
                      ? "Backup restored with a save warning"
                      : late
                        ? "Backup restore unconfirmed"
                        : "Restore failed",
                    error,
                  ),
                )
                if (late) {
                  const saved = await late
                  if (!settings.isActive()) return
                  if (!saved) {
                    notify?.({
                      tone: "error",
                      title: "Restore failed",
                      body: "The restored command was not saved. Check the current Original before retrying.",
                    })
                    return
                  }
                  const warning = settings.lateWarning(error)
                  notify?.(
                    warning
                      ? failure("Backup restored with a save warning", warning)
                      : success,
                  )
                  send({ type: "LATE_RESTORE", restoreId })
                }
                return
              }
              // A retired bundle can't verify a replacement owner's repair.
              // Closing just the list leaves the service and its toasts live.
              if (!settings.isActive()) return
              send({ type: "RESTORE_FINISHED", restored: true })
              notify?.(success)
            },
          )
          actions.setAppOriginalLaunchOptions(prop("profileKey"), command)
          return
        }
        const result = await copyCommand(
          prop("platform"),
          prop("capabilities"),
          command,
        )
        notify?.(result)
      },
      finishRestore({ prop, event }) {
        if (event.type !== "RESTORE_FINISHED" && event.type !== "LATE_RESTORE")
          return
        if (event.type === "LATE_RESTORE" || event.restored)
          prop("onRestored")?.()
      },
      async deleteBackup({ prop, context }) {
        const row = context.get("pending")
        if (
          !prop("capabilities").backups ||
          !row ||
          !isCurrent(prop("settings"), prop("profileKey"), row)
        )
          return
        const notify = prop("onNotify")
        try {
          await prop("settings").deleteBackup(prop("profileKey"), row.id)
        } catch (error) {
          notify?.(failure("Delete failed", error))
        }
      },
    },
  },
})

export function formatBackupDate(date: string) {
  const parsed = new Date(date)
  if (Number.isNaN(parsed.getTime())) return date
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(parsed)
}

export function connect(service: Service<BackupsSchema>) {
  const { state, context, send } = service
  const backups = context.get("backups")
  const pending = context.get("pending")
  const act = (
    type: "RESTORE" | "COPY" | "REQUEST_DELETE",
    backupId: string,
  ) => {
    const reviewed = backups.find((item) => item.id === backupId)
    if (reviewed) send({ type, backupId, reviewed })
  }
  return {
    state: state.get(),
    backups,
    loadError: context.get("loadError"),
    reload: () => send({ type: "RELOAD" }),
    pendingConfirmation: pending
      ? {
          type: "deleteBackup" as const,
          backupId: pending.id,
          title: "Delete original launch options backup",
          description: `Do you want to delete the backup from ${formatBackupDate(pending.date)}?`,
        }
      : null,
    restore: (backupId: string) => act("RESTORE", backupId),
    copy: (backupId: string) => act("COPY", backupId),
    requestDelete: (backupId: string) => act("REQUEST_DELETE", backupId),
    ...connectConfirmation(context.get("confirmationId"), send),
  }
}
