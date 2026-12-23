import {
  createMachine,
  type MachineState,
  type Params,
  type Service,
} from "@zag-js/core"
import type { Notification } from "../adapters/index.ts"
import type { SettingsService } from "../settings-service.ts"
import {
  type ConfirmationEvent,
  connectConfirmation,
  matchesConfirmation,
} from "./confirmation.ts"
import { createLaunchOptionActions } from "../settings/launch-option-actions.ts"
import {
  type LaunchOption,
  launchOptionFactory,
  type Settings,
} from "../shared.ts"
import { getCopyLabel } from "../utils/settings.ts"

type Field = Exclude<keyof LaunchOption, "id">
type Confirmation =
  | { type: "globalEnable"; id: string }
  | {
      type: "delete"
      id: string
      name: string
      deleteGroup: boolean
      ids: string[]
      valueId: string
    }
  | { type: "deleteValue"; id: string; name: string; valueId: string }

interface EditorSchema {
  props: {
    settings: SettingsService
    commonOnly?: boolean
    syncCommonFields?: boolean
    deleteByValueId?: boolean
    onSubmit?: (data: LaunchOption) => void
    onDelete?: () => void
    onUpdate?: () => void
    onNotify?: (notification: Notification) => void
  } & (
    | {
        mode: "create"
        defaultValue?: Partial<LaunchOption>
        launchOptionId?: never
      }
    | { mode: "edit"; launchOptionId: string; defaultValue?: never }
  )
  state:
    | "idle"
    | "confirmingGlobalEnable"
    | "confirmingDelete"
    | "confirmingDeleteValue"
  context: {
    confirmationId: number
    draft: LaunchOption | null
    submitting: boolean
    activeId: string | undefined
    syncedLaunchOptionIds: string[]
    deleteGroup: boolean
    showAdvanced: boolean
    priorityInput: string | null
    pending: Confirmation | null
    options: LaunchOption[]
  }
  event:
    | { type: "SET_FIELD"; field: Field; value: LaunchOption[Field] }
    | { type: "PRIORITY_INPUT"; value: string }
    | {
        type:
          | "BLUR_PRIORITY"
          | "TOGGLE_ADVANCED"
          | "SUBMIT"
          | "REQUEST_DELETE"
          | "VALUE_DELETED"
      }
    | ConfirmationEvent
    | { type: "MOVE_VALUE"; id: string; direction: -1 | 1 }
    | { type: "DUPLICATE_VALUE" | "REQUEST_DELETE_VALUE"; id: string }
    | { type: "SET_FALLBACK"; id: string; value: boolean }
  action:
    | "change"
    | "toggleAdvanced"
    | "submit"
    | "request"
    | "confirm"
    | "cancel"
    | "editValue"
    | "valueDeleted"
  effect: "subscribe"
  guard: never
}

type Editor = Params<EditorSchema>

function current(
  { context, prop }: Pick<Editor, "context" | "prop">,
  // Events may run before React commits the previous store notification.
  options = prop("settings").store.state.launchOptions,
  previous?: LaunchOption,
) {
  const ids = new Set(context.get("syncedLaunchOptionIds"))
  const draft = context.get("draft")
  const data =
    draft ??
    options.find(
      (item) => item.id === context.get("activeId") && ids.has(item.id),
    )
  // A nested edit may temporarily move a value out of the frozen group.
  // On deletion, retarget only within the group the active value just left.
  const valueId = (data ?? previous)?.valueId
  const siblings = options
    .filter((item) => ids.has(item.id) && item.valueId === valueId)
    .reverse()
  const hidePerValue = !draft && prop("commonOnly") !== false && !!data?.valueId
  return { data, options, siblings, hidePerValue }
}

function dropdownValue(
  { hidePerValue, siblings }: ReturnType<typeof current>,
  id: string,
) {
  return hidePerValue && siblings.find((item) => item.id === id)
}

function isCurrent(
  snapshot: ReturnType<typeof current>,
  pending: Confirmation,
) {
  if (pending.type === "deleteValue")
    return (
      snapshot.data?.valueId === pending.valueId &&
      !!dropdownValue(snapshot, pending.id)
    )
  if (snapshot.data?.id !== pending.id) return false
  if (pending.type !== "delete" || !pending.deleteGroup) return true
  const ids = new Set(pending.ids)
  return (
    snapshot.data.valueId === pending.valueId &&
    snapshot.siblings.length === ids.size &&
    snapshot.siblings.every((item) => ids.has(item.id))
  )
}

// Observe this recipe's own save, even when other editors queue writes.
function actions({ prop }: Editor, done?: (saved?: Settings) => void) {
  return createLaunchOptionActions((recipe) => {
    void prop("settings")
      .update(recipe)
      .then(
        (saved) => done?.(saved),
        (error: unknown) => {
          done?.()
          prop("onNotify")?.({
            tone: "error",
            title: "Unable to save launch option",
            body: error instanceof Error ? error.message : String(error),
          })
        },
      )
  })
}

function change(
  editor: Editor,
  field: keyof LaunchOption,
  value: LaunchOption[Field],
) {
  const { context, prop } = editor
  const { data, siblings } = current(editor)
  if (!data || field === "id" || context.get("submitting")) return
  if (field === "priority" && !Number.isFinite(value)) return
  if (
    !Object.prototype.hasOwnProperty.call(data, field) ||
    typeof data[field] !== typeof value
  )
    return
  if (field === "fallbackValue" && !data.valueId) return
  if (context.get("draft")) {
    context.set("draft", { ...data, [field]: value })
  } else {
    const ids = siblings.map((item) => item.id)
    actions(editor, (saved) => {
      if (saved) prop("onUpdate")?.()
    }).updateLaunchOption(data, field, value, prop("syncCommonFields"), ids)
  }
}

export function valueLabel(item: LaunchOption) {
  return item.valueName || item.on || item.name || "Unnamed"
}

const confirmation = {
  on: {
    CONFIRM: {
      guard: matchesConfirmation,
      target: "idle",
      actions: ["confirm"],
    },
    CANCEL: { guard: matchesConfirmation, target: "idle", actions: ["cancel"] },
  },
} satisfies MachineState<EditorSchema>

export const launchOptionEditorMachine = createMachine<EditorSchema>({
  initialState: () => "idle",
  context: ({ prop, bindable }) => ({
    confirmationId: bindable(() => ({ defaultValue: 0 })),
    // Same-tick submits must see both the latest field edit and any in-flight save.
    draft: bindable(() => ({
      sync: true,
      defaultValue:
        prop("mode") === "create"
          ? launchOptionFactory(prop("defaultValue"))
          : null,
    })),
    submitting: bindable(() => ({ defaultValue: false, sync: true })),
    activeId: bindable<string | undefined>(() => ({
      defaultValue: prop("launchOptionId"),
      // Consecutive removals must retarget from the latest sibling.
      sync: true,
    })),
    syncedLaunchOptionIds: bindable<string[]>(() => ({
      defaultValue: [],
      sync: true,
    })),
    deleteGroup: bindable(() => ({ defaultValue: false })),
    showAdvanced: bindable(() => ({ defaultValue: false })),
    priorityInput: bindable<string | null>(() => ({
      defaultValue: null,
      sync: true,
    })),
    pending: bindable<Confirmation | null>(() => ({ defaultValue: null })),
    options: bindable(() => ({
      defaultValue: prop("settings").store.state.launchOptions,
    })),
  }),
  effects: ["subscribe"],
  states: {
    idle: {
      on: {
        SET_FIELD: [
          {
            guard: (editor) =>
              editor.event.field === "enableGlobally" &&
              editor.event.value === true &&
              !!current(editor).data &&
              !editor.context.get("submitting"),
            target: "confirmingGlobalEnable",
            actions: ["request"],
          },
          { actions: ["change"] },
        ],
        PRIORITY_INPUT: { actions: ["change"] },
        BLUR_PRIORITY: { actions: ["change"] },
        TOGGLE_ADVANCED: { actions: ["toggleAdvanced"] },
        SUBMIT: { actions: ["submit"] },
        REQUEST_DELETE: {
          guard: (editor) =>
            editor.prop("mode") === "edit" && !!current(editor).data,
          target: "confirmingDelete",
          actions: ["request"],
        },
        REQUEST_DELETE_VALUE: {
          guard: (editor) => !!dropdownValue(current(editor), editor.event.id),
          target: "confirmingDeleteValue",
          actions: ["request"],
        },
        MOVE_VALUE: { actions: ["editValue"] },
        DUPLICATE_VALUE: { actions: ["editValue"] },
        SET_FALLBACK: { actions: ["editValue"] },
        VALUE_DELETED: { actions: ["valueDeleted"] },
      },
    },
    confirmingGlobalEnable: confirmation,
    confirmingDelete: confirmation,
    confirmingDeleteValue: confirmation,
  },
  implementations: {
    effects: {
      subscribe(editor) {
        const { prop, context } = editor
        const settings = prop("settings")
        function refresh(previous?: LaunchOption) {
          const options = settings.store.state.launchOptions
          context.set("options", options)
          if (context.get("draft")) return
          const active = options.find(
            (item) => item.id === context.get("activeId"),
          )
          if (active && !context.get("syncedLaunchOptionIds").length) {
            // Freeze membership on first load, even if a later rename collides
            // with another dropdown. Only our own duplicates may join.
            const ids = active.valueId
              ? options
                  .filter((item) => item.valueId === active.valueId)
                  .map((item) => item.id)
              : [active.id]
            context.set("syncedLaunchOptionIds", ids)
            context.set(
              "deleteGroup",
              !!active.valueId && !!prop("deleteByValueId"),
            )
          } else if (!active && prop("commonOnly") !== false) {
            // React can batch context writes until after this subscription.
            const { siblings } = current(editor, options, previous)
            const next =
              siblings.find((item) => item.fallbackValue) ?? siblings[0]
            if (next) context.set("activeId", next.id)
          }
        }
        refresh()
        // While every value is optimistically absent, a rollback can restore
        // a different sibling before the pending active deletion settles.
        let lastActive: LaunchOption | undefined
        return settings.store.subscribe(({ prevVal, currentVal }) => {
          if (prevVal.launchOptions === currentVal.launchOptions) return
          const before = current(editor, prevVal.launchOptions).data
          if (before) lastActive = before
          refresh(lastActive)
          const after = current(editor, currentVal.launchOptions)
          if (
            before?.id !== after.data?.id ||
            before?.priority !== after.data?.priority
          )
            context.set("priorityInput", null)
          const pending = context.get("pending")
          if (pending && !isCurrent(after, pending))
            editor.send({
              type: "CANCEL",
              confirmationId: context.get("confirmationId"),
            })
        })
      },
    },
    actions: {
      toggleAdvanced({ context }) {
        context.set("showAdvanced", (value) => !value)
      },
      change(editor) {
        const { event, context } = editor
        if (context.get("submitting")) return
        if (event.type === "SET_FIELD") {
          if (event.field === "priority") context.set("priorityInput", null)
          change(editor, event.field, event.value)
        } else if (event.type === "PRIORITY_INPUT") {
          context.set("priorityInput", event.value)
          if (event.value === "-") return
          const priority = Number(event.value)
          change(editor, "priority", Number.isFinite(priority) ? priority : 0)
        } else if (!Number.isFinite(Number(context.get("priorityInput")))) {
          context.set("priorityInput", null)
          change(editor, "priority", 0)
        }
      },
      submit(editor) {
        const { prop, context } = editor
        const draft = context.get("draft")
        if (!draft || context.get("submitting")) return
        context.set("submitting", true)
        const option = launchOptionFactory(draft)
        actions(editor, (saved) => {
          context.set("submitting", false)
          if (!saved) return
          context.set("draft", launchOptionFactory())
          context.set("priorityInput", null)
          prop("onSubmit")?.(option)
          prop("onNotify")?.({ tone: "success", title: "Launch option added" })
        }).createLaunchOption(option)
      },
      request(editor) {
        const { context, event } = editor
        context.set("confirmationId", (id) => id + 1)
        const snapshot = current(editor)
        const { data, siblings } = snapshot
        if (!data) return
        if (event.type === "REQUEST_DELETE_VALUE") {
          const value = dropdownValue(snapshot, event.id)
          if (value)
            context.set("pending", {
              type: "deleteValue",
              id: value.id,
              name: value.name || "Unnamed",
              valueId: value.valueId,
            })
        } else if (event.type === "REQUEST_DELETE") {
          const deleteGroup = context.get("deleteGroup")
          context.set("pending", {
            type: "delete",
            id: data.id,
            name: data.name || "Unnamed",
            deleteGroup,
            valueId: data.valueId,
            ids: deleteGroup ? siblings.map((item) => item.id) : [data.id],
          })
        } else {
          context.set("pending", { type: "globalEnable", id: data.id })
        }
      },
      cancel({ context }) {
        context.set("pending", null)
      },
      confirm(editor) {
        const { context, prop } = editor
        const pending = context.get("pending")
        context.set("pending", null)
        const snapshot = current(editor)
        if (!pending || !isCurrent(snapshot, pending)) return
        const { data } = snapshot
        if (pending.type === "globalEnable") {
          change(editor, "enableGlobally", true)
          return
        }
        const remove = actions(editor, (saved) => {
          if (!saved) {
            if (data?.id === pending.id) context.set("activeId", data.id)
            return
          }
          // A later optimistic deletion can already have emptied the list.
          // Only close for the write that actually removed the last value.
          if (
            pending.type === "delete" ||
            !current(editor, saved.launchOptions, data).siblings.length
          )
            prop("onDelete")?.()
          prop("onNotify")?.({
            tone: "success",
            title:
              pending.type === "delete" && pending.deleteGroup
                ? "Launch options removed"
                : "Launch option removed",
          })
        })
        if (pending.type === "delete" && pending.deleteGroup)
          remove.deleteLaunchOptionsByIds([...pending.ids], {
            valueId: pending.valueId,
          })
        else
          remove.deleteLaunchOption(
            pending.id,
            pending.type === "deleteValue" ? pending.valueId : undefined,
          )
      },
      valueDeleted(editor) {
        const saved = editor.prop("settings").persisted()
        if (saved && !current(editor, saved.launchOptions).data)
          editor.prop("onDelete")?.()
      },
      editValue(editor) {
        const { context, event } = editor
        const { siblings, hidePerValue } = current(editor)
        const value = siblings.find((item) => item.id === event.id)
        if (!hidePerValue || !value) return
        if (event.type === "MOVE_VALUE") {
          const target = siblings[siblings.indexOf(value) + event.direction]
          if (target) actions(editor).swapLaunchOptions(value.id, target.id)
        } else if (event.type === "SET_FALLBACK") {
          actions(editor).updateLaunchOption(
            value,
            "fallbackValue",
            event.value,
            false,
          )
        } else if (event.type === "DUPLICATE_VALUE") {
          const copy = launchOptionFactory({
            ...value,
            id: undefined,
            valueName: getCopyLabel(
              valueLabel(value),
              siblings.map(valueLabel),
            ),
          })
          context.set("syncedLaunchOptionIds", (ids) => [copy.id, ...ids])
          actions(editor, (saved) => {
            if (!saved)
              context.set("syncedLaunchOptionIds", (ids) =>
                ids.filter((id) => id !== copy.id),
              )
          }).createLaunchOption(copy)
        }
      },
    },
  },
})

export function quickSelectChoices(
  options: LaunchOption[],
  field: "group" | "valueId",
) {
  return [
    "",
    ...Array.from(
      new Set(options.map((item) => item[field]).filter(Boolean)),
    ).sort((a, b) => a.localeCompare(b)),
  ]
}

export function connect(service: Service<EditorSchema>) {
  const { context, state, send, prop } = service
  const { data, options, siblings, hidePerValue } = current(
    service,
    context.get("options"),
  )
  return {
    state: state.get(),
    mode: prop("mode"),
    pendingConfirmation: context.get("pending"),
    submitting: context.get("submitting"),
    canSubmit:
      state.matches("idle") &&
      !!context.get("draft") &&
      !context.get("submitting"),
    canDelete: state.matches("idle") && prop("mode") === "edit" && !!data,
    data,
    activeId: data?.id,
    siblings,
    syncedLaunchOptionIds: [...context.get("syncedLaunchOptionIds")],
    deleteGroup: context.get("deleteGroup"),
    hidePerValue,
    enableGlobally: hidePerValue
      ? siblings.some((item) => item.enableGlobally)
      : !!data?.enableGlobally,
    showAdvanced: context.get("showAdvanced"),
    priorityInput:
      context.get("priorityInput") ??
      (data?.priority ? String(data.priority) : ""),
    groupOptions: quickSelectChoices(options, "group"),
    valueIdOptions: quickSelectChoices(options, "valueId"),
    setField: <K extends Field>(field: K, value: LaunchOption[K]) =>
      send({ type: "SET_FIELD", field, value }),
    toggleAdvanced: () => send({ type: "TOGGLE_ADVANCED" }),
    setPriorityInput: (value: string) =>
      send({ type: "PRIORITY_INPUT", value }),
    blurPriority: () => send({ type: "BLUR_PRIORITY" }),
    submit: () => send({ type: "SUBMIT" }),
    requestDelete: () => send({ type: "REQUEST_DELETE" }),
    requestDeleteValue: (id: string) =>
      send({ type: "REQUEST_DELETE_VALUE", id }),
    moveValue: (id: string, direction: -1 | 1) =>
      send({ type: "MOVE_VALUE", id, direction }),
    duplicateValue: (id: string) => send({ type: "DUPLICATE_VALUE", id }),
    valueDeleted: () => send({ type: "VALUE_DELETED" }),
    setFallback: (id: string, value: boolean) =>
      send({ type: "SET_FALLBACK", id, value }),
    ...connectConfirmation(context.get("confirmationId"), send),
  }
}
