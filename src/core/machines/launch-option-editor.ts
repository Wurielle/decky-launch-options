import {
  createMachine,
  type MachineState,
  type Params,
  type Service,
} from "@zag-js/core"
import { isEqual } from "es-toolkit"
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
import { getCopyLabel, launchOptionTargets } from "../utils/settings.ts"

type Field = Exclude<
  keyof LaunchOption,
  "id" | "source" | "requireExplicitSelection"
>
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

type Pending = { dialog: Confirmation; targets: LaunchOption[] }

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
  refs: {
    submitted: { draft: LaunchOption; priorityInput: string | null } | null
  }
  context: {
    confirmationId: number
    draft: LaunchOption | null
    submitting: boolean
    activeId: string | undefined
    syncedLaunchOptionIds: string[]
    deleteGroup: boolean
    showAdvanced: boolean
    priorityInput: string | null
    pending: Pending | null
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

function reviewTargets(
  snapshot: ReturnType<typeof current>,
  dialog: Confirmation,
) {
  if (dialog.type === "globalEnable")
    return launchOptionTargets(snapshot.options, dialog.id)
  if (dialog.type === "delete" && dialog.deleteGroup)
    return [...snapshot.siblings].reverse()
  return snapshot.options.filter((item) => item.id === dialog.id)
}

function isCurrent(
  snapshot: ReturnType<typeof current>,
  { dialog: pending, targets }: Pending,
) {
  if (!isEqual(reviewTargets(snapshot, pending), targets)) return false
  if (pending.type === "deleteValue")
    return (
      snapshot.data?.valueId === pending.valueId &&
      !!dropdownValue(snapshot, pending.id)
    )
  return snapshot.data?.id === pending.id
}

// A late save consumes the ID even if the user has already started typing
// the next option. Only finish the original submission if it is untouched.
function reconcileCreate({ context, refs, prop, send }: Editor) {
  const submitted = refs.get("submitted")
  if (!submitted || context.get("submitting")) return
  const saved = prop("settings")
    .persisted()
    ?.launchOptions.find((item) => item.id === submitted.draft.id)
  if (!saved) return
  refs.set("submitted", null)
  const draft = context.get("draft")
  if (!draft || draft.id !== saved.id) return
  const fresh = launchOptionFactory()
  const pending = context.get("pending")
  if (
    !pending &&
    submitted.draft === draft &&
    submitted.priorityInput === context.get("priorityInput") &&
    isEqual(saved, draft)
  ) {
    context.set("draft", fresh)
    context.set("priorityInput", null)
    prop("onSubmit")?.(saved)
  } else {
    context.set("draft", { ...draft, id: fresh.id })
    if (pending)
      send({ type: "CANCEL", confirmationId: context.get("confirmationId") })
  }
}

// Observe this recipe's own save, even when other editors queue writes.
function actions(
  { prop }: Editor,
  done?: (saved?: Settings, warning?: boolean) => void,
) {
  return createLaunchOptionActions((recipe) => {
    void prop("settings")
      .update(recipe)
      .then(
        (saved) => done?.(saved),
        (error: unknown) => {
          // A write can reach disk before a durability check fails. Follow
          // the confirmed contents without showing a second success toast.
          const committed = prop("settings").committedSettings(error)
          done?.(committed, true)
          prop("onNotify")?.({
            tone: "error",
            title: committed
              ? "Launch option save warning"
              : "Unable to save launch option",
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
  const { data, siblings, options } = current(editor)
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
    }).updateLaunchOption(
      data,
      field,
      value,
      prop("syncCommonFields"),
      ids,
      field === "enableGlobally"
        ? launchOptionTargets(options, data.id)
        : undefined,
    )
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
  refs: () => ({ submitted: null }),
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
    pending: bindable<Pending | null>(() => ({ defaultValue: null })),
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
        type ActiveGroup = Pick<ReturnType<typeof current>, "data" | "siblings">
        function refresh(previous?: ActiveGroup) {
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
            let { siblings } = current(editor, options, previous?.data)
            // A rejected rename can also discard the active optimistic copy.
            // Follow only its previous frozen siblings if they moved together.
            if (!siblings.length && previous?.data?.valueId) {
              const ids = new Set(previous.siblings.map((item) => item.id))
              const restored = options.filter((item) => ids.has(item.id))
              if (
                restored[0]?.valueId &&
                restored.every((item) => item.valueId === restored[0].valueId)
              )
                siblings = restored.reverse()
            }
            const next =
              siblings.find((item) => item.fallbackValue) ?? siblings[0]
            if (next) context.set("activeId", next.id)
          }
        }
        refresh()
        if (context.get("draft"))
          return settings.store.subscribe(() => {
            context.set("options", settings.store.state.launchOptions)
            reconcileCreate(editor)
          })
        // While every value is optimistically absent, a rollback can restore
        // a different sibling before the pending active deletion settles.
        let lastActive: ActiveGroup | undefined
        return settings.store.subscribe(({ prevVal, currentVal }) => {
          if (prevVal.launchOptions === currentVal.launchOptions) return
          const { data, siblings } = current(editor, prevVal.launchOptions)
          if (data) lastActive = { data, siblings }
          refresh(lastActive)
          const after = current(editor, currentVal.launchOptions)
          if (
            data?.id !== after.data?.id ||
            data?.priority !== after.data?.priority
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
        const { prop, context, refs } = editor
        const draft = context.get("draft")
        if (!draft || context.get("submitting")) return
        // A pre-existing ID can reappear when a queued deletion rolls back.
        const saved = prop("settings").persisted()
        if (saved && !saved.launchOptions.some((item) => item.id === draft.id))
          refs.set("submitted", {
            draft,
            priorityInput: context.get("priorityInput"),
          })
        context.set("submitting", true)
        const option = launchOptionFactory(draft)
        actions(editor, (saved, warning) => {
          context.set("submitting", false)
          if (!saved) return reconcileCreate(editor)
          refs.set("submitted", null)
          context.set("draft", launchOptionFactory())
          context.set("priorityInput", null)
          prop("onSubmit")?.(option)
          if (!warning)
            prop("onNotify")?.({
              tone: "success",
              title: "Launch option added",
            })
        }).createLaunchOption(option)
      },
      request(editor) {
        const { context, event } = editor
        context.set("confirmationId", (id) => id + 1)
        const snapshot = current(editor)
        const { data, siblings } = snapshot
        if (!data) return
        const review = (dialog: Confirmation) =>
          context.set("pending", {
            dialog,
            targets: reviewTargets(snapshot, dialog),
          })
        if (event.type === "REQUEST_DELETE_VALUE") {
          const value = dropdownValue(snapshot, event.id)
          if (value)
            review({
              type: "deleteValue",
              id: value.id,
              name: value.name || "Unnamed",
              valueId: value.valueId,
            })
        } else if (event.type === "REQUEST_DELETE") {
          const deleteGroup = context.get("deleteGroup")
          review({
            type: "delete",
            id: data.id,
            name: data.name || "Unnamed",
            deleteGroup,
            valueId: data.valueId,
            ids: deleteGroup ? siblings.map((item) => item.id) : [data.id],
          })
        } else {
          review({ type: "globalEnable", id: data.id })
        }
      },
      cancel({ context }) {
        context.set("pending", null)
      },
      confirm(editor) {
        const { context, prop } = editor
        const review = context.get("pending")
        context.set("pending", null)
        const snapshot = current(editor)
        if (!review || !isCurrent(snapshot, review)) return
        const { dialog: pending, targets } = review
        const { data } = snapshot
        if (pending.type === "globalEnable") {
          change(editor, "enableGlobally", true)
          return
        }
        const remove = actions(editor, (saved, warning) => {
          if (!saved) {
            // A rejected duplicate may have vanished permanently. Keep the
            // sibling chosen by the subscription unless this value returned.
            if (
              data?.id === pending.id &&
              prop("settings").store.state.launchOptions.some(
                (item) => item.id === data.id && item.valueId === data.valueId,
              )
            )
              context.set("activeId", data.id)
            return
          }
          // A later optimistic deletion can already have emptied the list.
          // Only close for the write that actually removed the last value.
          if (
            pending.type === "delete" ||
            !current(editor, saved.launchOptions, data).siblings.length
          )
            prop("onDelete")?.()
          if (warning) return
          prop("onNotify")?.({
            tone: "success",
            title:
              pending.type === "delete" && pending.deleteGroup
                ? "Launch options removed"
                : "Launch option removed",
          })
        })
        if (pending.type === "delete" && pending.deleteGroup)
          remove.deleteLaunchOptionsByIds(
            [...pending.ids],
            {
              valueId: pending.valueId,
            },
            targets,
          )
        else remove.deleteLaunchOption(pending.id, pending.valueId, targets[0])
      },
      valueDeleted(editor) {
        const saved = editor.prop("settings").persisted()
        if (saved && !current(editor, saved.launchOptions).data)
          editor.prop("onDelete")?.()
      },
      editValue(editor) {
        const { context, event } = editor
        const { options, siblings, hidePerValue } = current(editor)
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
            source: undefined,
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
          }).createLaunchOption(copy, {
            id: value.id,
            reviewed: launchOptionTargets(options, value.id),
          })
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
    pendingConfirmation: context.get("pending")?.dialog ?? null,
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
