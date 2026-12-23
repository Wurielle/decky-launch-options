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
    onNotify?: (notification: Notification) => void
    onRestored?: () => void
  }
  state: "loading" | "ready" | "confirmingDelete" | "restoring"
  context: {
    backups: Backup[]
    pendingId: string | null
    confirmationId: number
  }
  event:
    | { type: "BACKUPS_UPDATED"; backups: Backup[]; error: Error | null }
    | { type: "RESTORE"; backupId: string }
    | { type: "RESTORE_FINISHED"; notification: Notification }
    | { type: "COPY"; backupId: string }
    | { type: "REQUEST_DELETE"; backupId: string }
    | ConfirmationEvent
    | { type: "NOTIFY"; notification: Notification }
  action:
    | "updateBackups"
    | "select"
    | "clear"
    | "restoreOrCopy"
    | "finishRestore"
    | "deleteBackup"
    | "notify"
  effect: "observeBackups"
  guard: "hasBackup"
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
    backups: bindable<Backup[]>(() => ({ defaultValue: [] })),
    pendingId: bindable<string | null>(() => ({ defaultValue: null })),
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
          event.backups.some(
            (backup) => backup.id === context.get("pendingId"),
          ),
        actions: ["updateBackups"],
      },
      { target: "ready", actions: ["updateBackups"] },
    ],
    NOTIFY: { actions: ["notify"] },
  },
  states: {
    loading: {},
    ready: {
      entry: ["clear"],
      on: {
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
      hasBackup: ({ context, event, prop }) =>
        prop("capabilities").backups &&
        (event.type !== "RESTORE" ||
          prop("capabilities").originalLaunchOptions) &&
        (event.type !== "COPY" || prop("capabilities").copyCommand) &&
        "backupId" in event &&
        context.get("backups").some((backup) => backup.id === event.backupId),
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
            const ids = new Set(result.data?.map(({ id }) => id))
            const remaining = visible.filter(({ id }) => ids.has(id))
            if (remaining.length === visible.length) return
            visible = remaining
          } else {
            visible = result.isSuccess ? result.data : []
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
      updateBackups({ context, event, prop }) {
        if (event.type !== "BACKUPS_UPDATED") return
        context.set("backups", event.backups)
        if (event.error)
          prop("onNotify")?.(failure("Failed to load backups", event.error))
      },
      select({ context, event }) {
        context.set("confirmationId", (id) => id + 1)
        if (event.type === "REQUEST_DELETE")
          context.set("pendingId", event.backupId)
      },
      clear({ context }) {
        context.set("pendingId", null)
      },
      async restoreOrCopy({ context, event, prop, send }) {
        if (event.type !== "COPY" && event.type !== "RESTORE") return
        const backup = context
          .get("backups")
          .find((item) => item.id === event.backupId)
        if (!backup) return
        const { command } = backup
        const notify = (notification: Notification) =>
          send({
            type: event.type === "RESTORE" ? "RESTORE_FINISHED" : "NOTIFY",
            notification,
          })
        const body = command || "(empty)"
        if (event.type === "RESTORE") {
          const settings = prop("settings")
          const actions = createProfileActions(
            () => settings.store.state,
            async (recipe) => {
              try {
                await settings.update(recipe)
                notify({ tone: "success", title: "Backup restored", body })
              } catch (error) {
                notify(failure("Restore failed", error))
              }
            },
          )
          actions.setAppOriginalLaunchOptions(prop("profileKey"), command)
          return
        }
        notify(
          await copyCommand(prop("platform"), prop("capabilities"), command),
        )
      },
      finishRestore({ prop, event }) {
        if (event.type !== "RESTORE_FINISHED") return
        prop("onNotify")?.(event.notification)
        if (event.notification.tone === "success") prop("onRestored")?.()
      },
      async deleteBackup({ prop, context, send }) {
        const id = context.get("pendingId")
        if (id === null) return
        try {
          await prop("settings").deleteBackup(prop("profileKey"), id)
        } catch (error) {
          send({
            type: "NOTIFY",
            notification: failure("Delete failed", error),
          })
        }
      },
      notify({ prop, event }) {
        if (event.type === "NOTIFY") prop("onNotify")?.(event.notification)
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
  const pending = backups.find(
    (backup) => backup.id === context.get("pendingId"),
  )
  return {
    state: state.get(),
    backups,
    pendingConfirmation: pending
      ? {
          type: "deleteBackup" as const,
          backupId: pending.id,
          title: "Delete original launch options backup",
          description: `Do you want to delete the backup from ${formatBackupDate(pending.date)}?`,
        }
      : null,
    restore: (backupId: string) => send({ type: "RESTORE", backupId }),
    copy: (backupId: string) => send({ type: "COPY", backupId }),
    requestDelete: (backupId: string) =>
      send({ type: "REQUEST_DELETE", backupId }),
    ...connectConfirmation(context.get("confirmationId"), send),
  }
}
