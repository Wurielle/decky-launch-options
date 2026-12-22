import { createMachine, type Params, type Service } from "@zag-js/core"
import type { Notification } from "../adapters/index.ts"
import type { SettingsService } from "../settings-service.ts"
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
  action: "setField" | "submit" | "finishSubmit" | "remove" | "request"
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

// Bind the existing recipes to the promise for this particular save.
function actions(
  { prop, send }: EditorParams,
  operation: "create" | "update" | "delete",
) {
  const notify = prop("onNotify")
  return createEnvironmentVariableMergeActions(async (recipe) => {
    try {
      await prop("settings").update(recipe)
    } catch (error) {
      if (operation === "create") send({ type: "SUBMIT_DONE", success: false })
      notify?.({
        tone: "error",
        title: `Could not ${operation} environment variable merge`,
        body: error instanceof Error ? error.message : String(error),
      })
      return
    }
    if (operation === "create") send({ type: "SUBMIT_DONE", success: true })
    if (operation === "delete") prop("onDelete")?.()
    if (operation !== "update") {
      notify?.({
        tone: "success",
        title:
          operation === "create"
            ? "Environment variable merge added"
            : "Environment variable merge removed",
      })
    }
  })
}

export const envVarMergeEditorMachine = createMachine<EnvVarMergeEditorSchema>({
  initialState: () => "idle",
  context({ bindable, prop }) {
    const data =
      prop("mode") === "create"
        ? environmentVariableMergeFactory(prop("defaultValue"))
        : findMerge(prop)
    return {
      confirmationId: bindable(() => ({ defaultValue: 0 })),
      // Same-tick submits must see both the latest draft and any save in flight.
      data: bindable(() => ({ defaultValue: data, sync: true })),
      submitting: bindable(() => ({ defaultValue: false, sync: true })),
    }
  },
  effects: ["subscribe"],
  states: {
    idle: {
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
      subscribe({ prop, context, send }) {
        if (prop("mode") !== "edit") return
        context.set("data", findMerge(prop))
        return prop("settings").store.subscribe(({ currentVal, prevVal }) => {
          if (
            currentVal.environmentVariableMerges ===
            prevVal.environmentVariableMerges
          )
            return
          const merge = findMerge(prop)
          context.set("data", merge)
          if (!merge)
            send({
              type: "CANCEL",
              confirmationId: context.get("confirmationId"),
            })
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
        const { prop, context } = params
        const data = context.get("data")
        if (prop("mode") !== "create" || !data || context.get("submitting"))
          return
        context.set("submitting", true)
        actions(params, "create").createEnvironmentVariableMerge(
          environmentVariableMergeFactory(data),
        )
      },
      finishSubmit({ context, event, prop }) {
        if (event.type !== "SUBMIT_DONE" || !context.get("submitting")) return
        context.set("submitting", false)
        const data = context.get("data")
        if (event.success && data) {
          prop("onSubmit")?.({ ...data })
          context.set("data", environmentVariableMergeFactory())
        }
      },
      request({ context }) {
        context.set("confirmationId", (id) => id + 1)
      },
      remove(params) {
        const merge = params.context.get("data")
        if (merge && merge.id === params.prop("id"))
          actions(params, "delete").deleteEnvironmentVariableMerge(merge.id)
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
