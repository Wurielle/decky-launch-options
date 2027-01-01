import { createMachine, type Params, type Service } from "@zag-js/core"
import { isEqual } from "es-toolkit"
import type { Notification } from "../adapters/index.ts"
import type { SettingsService } from "../settings-service.ts"
import { notificationName } from "./notification.ts"
import {
  type ConfirmationEvent,
  connectConfirmation,
  matchesConfirmation,
} from "./confirmation.ts"
import { createEnvironmentVariableMergeActions } from "../settings/environment-variable-merge-actions.ts"
import {
  type EnvironmentVariableMerge,
  environmentVariableMergeFactory,
} from "../shared.ts"

type Field = "name" | "delimiter"

interface EnvVarMergeEditorSchema {
  props: {
    settings: SettingsService
    onNotify?: (notification: Notification) => void
    mode: "create" | "edit"
    id?: string
    defaultValue?: Partial<EnvironmentVariableMerge>
    onSubmit?: (data: EnvironmentVariableMerge) => void
    onDelete?: () => void
  }
  state: "idle" | "confirmingDelete"
  refs: {
    reviewed: EnvironmentVariableMerge | null
    submitted: EnvironmentVariableMerge | null
  }
  context: {
    confirmationId: number
    data: EnvironmentVariableMerge | null
    submitting: boolean
  }
  event:
    | { type: "CHANGE"; field: Field; value: string }
    | { type: "SUBMIT" | "DELETE" }
    | ConfirmationEvent
    | { type: "SUBMIT_DONE"; success: boolean }
  action:
    "setField" | "submit" | "finishSubmit" | "remove" | "request" | "clear"
  effect: "subscribe"
  guard: "canDelete"
}

type EditorParams = Params<EnvVarMergeEditorSchema>

function findMerge(prop: EditorParams["prop"]) {
  const id = prop("id")
  return (
    prop("settings").store.state.environmentVariableMerges.find(
      (item) => item.id === id,
    ) ?? null
  )
}

// A timed-out save can appear in the confirmed store after editing resumes.
// Retire the submitted ID, but never clear newer input or close its form.
function reconcileCreate({ prop, context, refs }: EditorParams) {
  const submitted = refs.get("submitted")
  if (!submitted || context.get("submitting")) return
  const saved = prop("settings")
    .persisted()
    ?.environmentVariableMerges.find((item) => item.id === submitted.id)
  if (!saved) return
  refs.set("submitted", null)
  const data = context.get("data")
  if (!data || data.id !== saved.id) return
  const fresh = environmentVariableMergeFactory()
  if (data === submitted && isEqual(saved, submitted)) {
    context.set("data", fresh)
    prop("onSubmit")?.(saved)
  } else context.set("data", { ...data, id: fresh.id })
}

// Bind the existing recipes to the promise for this particular save.
function actions(
  { prop, send, context }: EditorParams,
  operation: "create" | "update" | "delete",
) {
  const notify = prop("onNotify")
  const name =
    notificationName(context.get("data")?.name) ??
    "The environment variable merge"
  return createEnvironmentVariableMergeActions(async (recipe) => {
    try {
      await prop("settings").update(recipe)
    } catch (error) {
      const committed = prop("settings").committedSettings(error)
      if (operation === "create")
        send({ type: "SUBMIT_DONE", success: !!committed })
      if (operation === "delete" && committed) prop("onDelete")?.()
      notify?.({
        tone: "error",
        title: committed
          ? "Environment variable merge save warning"
          : `Could not ${operation} environment variable merge`,
        body: error instanceof Error ? error.message : String(error),
      })
      return
    }
    if (operation === "create") send({ type: "SUBMIT_DONE", success: true })
    if (operation === "delete") prop("onDelete")?.()
    if (operation !== "update") {
      const action = operation === "create" ? "added" : "removed"
      notify?.({
        tone: "success",
        title: `Environment variable merge ${action}`,
        body: `${name} has been ${action}.`,
      })
    }
  })
}

export const envVarMergeEditorMachine = createMachine<EnvVarMergeEditorSchema>({
  initialState: () => "idle",
  refs: () => ({ reviewed: null, submitted: null }),
  context({ bindable, prop }) {
    const data =
      prop("mode") === "create"
        ? environmentVariableMergeFactory(prop("defaultValue"))
        : findMerge(prop)
    return {
      confirmationId: bindable(() => ({ defaultValue: 0, sync: true })),
      // Same-tick submits must see both the latest draft and any save in flight.
      data: bindable(() => ({ defaultValue: data, sync: true })),
      submitting: bindable(() => ({ defaultValue: false, sync: true })),
    }
  },
  effects: ["subscribe"],
  states: {
    idle: {
      entry: ["clear"],
      on: {
        CHANGE: { actions: ["setField"] },
        SUBMIT: { actions: ["submit"] },
        SUBMIT_DONE: { actions: ["finishSubmit"] },
        DELETE: {
          guard: "canDelete",
          target: "confirmingDelete",
          actions: ["request"],
        },
      },
    },
    confirmingDelete: {
      on: {
        CONFIRM: {
          guard: matchesConfirmation,
          target: "idle",
          actions: ["remove"],
        },
        CANCEL: { guard: matchesConfirmation, target: "idle" },
      },
    },
  },
  implementations: {
    guards: {
      canDelete: ({ prop }) => prop("mode") === "edit" && !!findMerge(prop),
    },
    effects: {
      subscribe(params) {
        const { prop, context, send, refs } = params
        if (prop("mode") === "create")
          return prop("settings").store.subscribe(() => reconcileCreate(params))
        context.set("data", findMerge(prop))
        return prop("settings").store.subscribe(({ currentVal, prevVal }) => {
          if (
            currentVal.environmentVariableMerges ===
            prevVal.environmentVariableMerges
          )
            return
          const merge = findMerge(prop)
          context.set("data", merge)
          const reviewed = refs.get("reviewed")
          if (reviewed && !isEqual(merge, reviewed)) {
            refs.set("reviewed", null)
            send({
              type: "CANCEL",
              confirmationId: context.get("confirmationId"),
            })
          }
        })
      },
    },
    actions: {
      setField(params) {
        const { prop, context, event } = params
        if (event.type !== "CHANGE" || context.get("submitting")) return
        const { field, value } = event
        if (field !== "name" && field !== "delimiter") return
        const data = context.get("data")
        if (!data || data[field] === value) return
        if (prop("mode") === "create") {
          context.set("data", { ...data, [field]: value })
        } else {
          actions(params, "update").updateEnvironmentVariableMerge(
            data,
            field,
            value,
          )
        }
      },
      submit(params) {
        const { prop, context, refs } = params
        const data = context.get("data")
        if (prop("mode") !== "create" || !data || context.get("submitting"))
          return
        // A pre-existing ID can reappear when a queued deletion rolls back.
        const saved = prop("settings").persisted()
        if (
          saved &&
          !saved.environmentVariableMerges.some((item) => item.id === data.id)
        )
          refs.set("submitted", data)
        context.set("submitting", true)
        actions(params, "create").createEnvironmentVariableMerge(
          environmentVariableMergeFactory(data),
        )
      },
      finishSubmit(params) {
        const { context, event, prop, refs } = params
        if (event.type !== "SUBMIT_DONE" || !context.get("submitting")) return
        context.set("submitting", false)
        if (!event.success) return reconcileCreate(params)
        refs.set("submitted", null)
        const data = context.get("data")
        if (data) {
          prop("onSubmit")?.({ ...data })
          context.set("data", environmentVariableMergeFactory())
        }
      },
      request({ context, refs }) {
        refs.set("reviewed", context.get("data"))
        context.set("confirmationId", (id) => id + 1)
      },
      clear({ refs }) {
        refs.set("reviewed", null)
      },
      remove(params) {
        const merge = params.refs.get("reviewed")
        if (merge && isEqual(merge, findMerge(params.prop)))
          actions(params, "delete").deleteEnvironmentVariableMerge(
            merge.id,
            merge,
          )
      },
    },
  },
})

export function connect({
  state,
  prop,
  context,
  send,
}: Service<EnvVarMergeEditorSchema>) {
  const data = context.get("data")
  const mode = prop("mode")
  const submitting = context.get("submitting")
  return {
    state: state.get(),
    mode,
    data,
    submitting,
    canSubmit: mode === "create" && !submitting,
    canDelete: mode === "edit" && !!data && state.matches("idle"),
    pendingConfirmation:
      state.matches("confirmingDelete") && data
        ? { type: "delete" as const, id: data.id, name: data.name || "Unnamed" }
        : null,
    setField: (field: Field, value: string) =>
      send({ type: "CHANGE", field, value }),
    submit: () => send({ type: "SUBMIT" }),
    requestDelete: () => send({ type: "DELETE" }),
    ...connectConfirmation(context.get("confirmationId"), send),
  }
}
