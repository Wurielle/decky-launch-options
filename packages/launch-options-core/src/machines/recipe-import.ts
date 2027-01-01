import { createMachine, type Service } from "@zag-js/core"
import { sortBy } from "es-toolkit"
import type { Notification } from "../adapters/index.ts"
import type { SettingsService } from "../settings-service.ts"
import { connectConfirmation, matchesConfirmation } from "./confirmation.ts"
import { notificationName } from "./notification.ts"
import {
  createLaunchOptionActions,
  importCommandError,
  resolveImportDefaults,
} from "../settings/launch-option-actions.ts"
import {
  environmentVariableMergeFactory,
  launchOptionFactory,
  type LaunchOption,
  type EnvironmentVariableMerge,
  type Recipe,
} from "../shared.ts"

export type RecipeInput = Partial<Recipe> | Partial<LaunchOption>[]

function importSuccess(input: RecipeInput): Notification {
  if (!Array.isArray(input)) {
    const name = notificationName(input.name)
    return {
      tone: "success",
      title: "Recipe imported",
      body: `${name ?? "The"} recipe has been imported.`,
    }
  }
  if (input.length === 1) {
    const name = notificationName(input[0]?.name) ?? "The launch option"
    return {
      tone: "success",
      title: "Launch option imported",
      body: `${name} has been imported.`,
    }
  }
  return {
    tone: "success",
    title: "Launch options imported",
    body: `${input.length} launch options have been imported.`,
  }
}

function preview(input: RecipeInput) {
  const recipe = Array.isArray(input) ? { launchOptions: input } : input
  return {
    success: importSuccess(input),
    // Keep malformed payloads out of both the rendered preview and the save.
    commandError: importCommandError(recipe.launchOptions ?? []),
    launchOptions: sortBy(
      (recipe.launchOptions ?? []).map(launchOptionFactory),
      ["name"],
    ),
    environmentVariableMerges: sortBy(
      (recipe.environmentVariableMerges ?? []).map(
        environmentVariableMergeFactory,
      ),
      ["name"],
    ),
  }
}

export type RecipeImportSave = (
  options: LaunchOption[],
  merges: EnvironmentVariableMerge[],
) => Promise<void>

interface RecipeImportSchema {
  props: {
    settings: SettingsService
    initialRecipe?: RecipeInput
    save?: RecipeImportSave
    /** The host shows ordinary failures inline. Success still goes to onNotify. */
    inlineResult?: boolean
    isActive?: () => boolean
    onSubmit?: () => void
    onCancel?: () => void
    onNotify?: (notification: Notification) => void
  }
  state:
    | "closed"
    | "reviewing"
    | "confirmingSkipReview"
    | "importing"
    | "awaitingSave"
  context: {
    preview: ReturnType<typeof preview>
    existing: LaunchOption[]
    loading: boolean
    error: string
    confirmationId: number
  }
  event:
    | { type: "OPEN"; recipe: RecipeInput }
    | { type: "REQUEST_ADD_ALL_WITHOUT_REVIEW" }
    | { type: "CANCEL"; confirmationId: number }
    | {
        type: "SUBMIT" | "CONFIRM"
        confirmationId: number
        reviewed: LaunchOption[]
      }
    | { type: "IMPORTED"; confirmationId: number; warning?: string }
    | { type: "PENDING" }
    | { type: "FAILED"; confirmationId: number; error: unknown }
  action: "prepare" | "close" | "importRecipe" | "notify" | "nextDialog"
  guard: "canImport" | "canApprove" | "canComplete"
  effect: "watchLoading"
}

function canImport({
  context,
  prop,
}: Pick<Service<RecipeImportSchema>, "context" | "prop">) {
  const { launchOptions, environmentVariableMerges } = context.get("preview")
  return (
    prop("isActive")?.() !== false &&
    !context.get("loading") &&
    !!(launchOptions.length || environmentVariableMerges.length)
  )
}

export const recipeImportMachine = createMachine<RecipeImportSchema>({
  initialState: ({ prop }) => (prop("initialRecipe") ? "reviewing" : "closed"),
  context({ bindable, prop }) {
    // React runs context on every render. Sort and assign preview IDs only once.
    const initial = bindable.ref<ReturnType<typeof preview> | null>(null)
    if (!initial.get()) initial.set(preview(prop("initialRecipe") ?? {}))
    return {
      confirmationId: bindable(() => ({ defaultValue: 0 })),
      preview: bindable(() => ({ defaultValue: initial.get()! })),
      existing: bindable(() => ({
        defaultValue: prop("settings").store.state.launchOptions,
      })),
      error: bindable(() => ({ defaultValue: "" })),
      loading: bindable(() => ({
        defaultValue: !prop("settings").persisted(),
      })),
    }
  },
  effects: ["watchLoading"],
  states: {
    closed: {
      entry: ["close"],
      on: { OPEN: { target: "reviewing", actions: ["prepare"] } },
    },
    reviewing: {
      entry: ["nextDialog"],
      on: {
        REQUEST_ADD_ALL_WITHOUT_REVIEW: {
          guard: "canImport",
          target: "confirmingSkipReview",
        },
        SUBMIT: { guard: "canApprove", target: "importing" },
        CANCEL: { guard: matchesConfirmation, target: "closed" },
      },
    },
    confirmingSkipReview: {
      entry: ["nextDialog"],
      on: {
        CONFIRM: { guard: "canApprove", target: "importing" },
        CANCEL: { guard: matchesConfirmation, target: "reviewing" },
      },
    },
    importing: {
      entry: ["importRecipe"],
      on: {
        PENDING: { target: "awaitingSave", actions: ["notify"] },
        IMPORTED: {
          guard: "canComplete",
          target: "closed",
          actions: ["notify"],
        },
        FAILED: {
          guard: matchesConfirmation,
          target: "reviewing",
          actions: ["notify"],
        },
      },
    },
    // The host can still commit after timeout. Keep dismissal available but
    // don't allow a duplicate submission, or close a replacement preview.
    awaitingSave: {
      on: {
        CANCEL: { guard: matchesConfirmation, target: "closed" },
        IMPORTED: {
          guard: "canComplete",
          target: "closed",
          actions: ["notify"],
        },
        FAILED: {
          guard: matchesConfirmation,
          target: "reviewing",
          actions: ["notify"],
        },
      },
    },
  },
  implementations: {
    guards: {
      canImport,
      // The review can be dismissed between the save and Zag's queued event.
      canComplete: (params) =>
        matchesConfirmation(params) &&
        params.prop("settings").isActive?.() !== false &&
        params.prop("isActive")?.() !== false,
      canApprove: (params) => {
        if (!matchesConfirmation(params) || !canImport(params)) return false
        const { event, prop } = params
        // A skip-review approval can already be queued when the subscription
        // cancels its dialog. Check both approval paths against the live store.
        if (event.type !== "SUBMIT" && event.type !== "CONFIRM") return false
        const current = resolveImportDefaults(
          prop("settings").store.state.launchOptions,
          params.context.get("preview").launchOptions,
        ).options
        return (
          current.length === event.reviewed.length &&
          current.every(
            (item, index) =>
              item.id === event.reviewed[index]?.id &&
              item.enableGlobally === event.reviewed[index].enableGlobally,
          )
        )
      },
    },
    effects: {
      watchLoading({ prop, context, state, send }) {
        const settings = prop("settings")
        const refresh = () => {
          const current = settings.store.state.launchOptions
          if (
            state.matches("confirmingSkipReview") &&
            current !== context.get("existing")
          )
            send({
              type: "CANCEL",
              confirmationId: context.get("confirmationId"),
            })
          context.set("existing", current)
          context.set("loading", !settings.persisted())
        }
        refresh()
        return settings.store.subscribe(refresh)
      },
    },
    actions: {
      nextDialog({ context }) {
        context.set("confirmationId", (id) => id + 1)
      },
      prepare({ context, event }) {
        context.set("error", "")
        if (event.type === "OPEN") context.set("preview", preview(event.recipe))
      },
      close({ context, event, prop }) {
        if (event.type !== "IMPORTED" && event.type !== "CANCEL") return
        context.set("preview", preview({}))
        if (event.type === "IMPORTED") prop("onSubmit")?.()
        else prop("onCancel")?.()
      },
      async importRecipe({ prop, context, send, event }) {
        context.set("error", "")
        if (event.type !== "SUBMIT" && event.type !== "CONFIRM") return
        const { reviewed, confirmationId } = event
        const settings = prop("settings")
        const { launchOptions, environmentVariableMerges, commandError } =
          context.get("preview")
        if (commandError) {
          send({
            type: "FAILED",
            confirmationId,
            error: new Error(commandError),
          })
          return
        }
        const active = () =>
          settings.isActive?.() !== false && prop("isActive")?.() !== false
        const complete = (warning?: string) => {
          if (active()) send({ type: "IMPORTED", confirmationId, warning })
        }
        const handleError = async (error: unknown) => {
          if (!active()) return
          if (settings.committedSettings(error)) {
            complete(error instanceof Error ? error.message : String(error))
            return
          }
          const late = settings.lateCommit(error)
          if (late) {
            send({ type: "PENDING" })
            if (await late) {
              complete(settings.lateWarning(error))
              return
            }
            if (!active()) return
            error = new Error(
              "The recipe was not saved. Review the current settings before retrying.",
            )
          }
          if (active()) send({ type: "FAILED", confirmationId, error })
        }
        // Preset recovery persists through the same settings queue, with its
        // own rules for protected globals and initially inactive controls.
        const save = prop("save")
        if (save) {
          try {
            await save(launchOptions, environmentVariableMerges)
            complete()
          } catch (error) {
            await handleError(error)
          }
          return
        }
        // Await this write even if a store listener queues another edit.
        const actions = createLaunchOptionActions(async (recipe) => {
          try {
            await settings.update((draft) => {
              recipe(draft)
              // A failed optimistic edit may change global defaults on replay.
              const globals = new Set(
                draft.launchOptions
                  .filter((item) => item.enableGlobally)
                  .map((item) => item.id),
              )
              if (
                reviewed.some(
                  (item) => !!item.enableGlobally !== globals.has(item.id),
                )
              )
                throw new Error(
                  "Global launch options changed. Review the recipe again.",
                )
            })
            complete()
          } catch (error) {
            await handleError(error)
          }
        })
        actions.batchCreateLaunchOptions(
          launchOptions,
          environmentVariableMerges,
        )
      },
      notify({ prop, event, context }) {
        if (event.type === "FAILED") {
          const body =
            event.error instanceof Error
              ? event.error.message
              : String(event.error)
          context.set("error", body)
          if (!prop("inlineResult"))
            prop("onNotify")?.({
              tone: "error",
              title: "Recipe import failed",
              body,
            })
          return
        }
        if (event.type === "PENDING") {
          prop("onNotify")?.({
            tone: "info",
            title: "Recipe save still pending",
            body: "You can dismiss this review. The save may still finish.",
          })
          return
        }
        if (event.type === "IMPORTED")
          prop("onNotify")?.(
            event.warning !== undefined
              ? {
                  tone: "error",
                  title: "Recipe import warning",
                  body: event.warning,
                }
              : context.get("preview").success,
          )
      },
    },
  },
})

export function connect(service: Service<RecipeImportSchema>) {
  const { state, context, send } = service
  const confirmationId = context.get("confirmationId")
  const { launchOptions: incoming, environmentVariableMerges } =
    context.get("preview")
  const { options: launchOptions } = resolveImportDefaults(
    context.get("existing"),
    incoming,
  )
  const both = launchOptions.length > 0 && environmentVariableMerges.length > 0
  const importItems = both
    ? "launch options and environment variable merges"
    : environmentVariableMerges.length
      ? "environment variable merges"
      : "launch options"
  const hasGlobalOptions = launchOptions.some((option) => option.enableGlobally)
  const defaultWarning = launchOptions.some((item) =>
    item.valueId ? item.on : item.off,
  )
    ? "Dropdown defaults and Off commands may run even for apps you haven't configured. "
    : ""
  const warning =
    (launchOptions.length
      ? "Malicious launch options can execute unwanted commands or modify files when an application starts. "
      : "") +
    (hasGlobalOptions
      ? "Globally enabled launch options run for all applications. "
      : "") +
    defaultWarning +
    (environmentVariableMerges.length
      ? "Environment variable merges affect how environment variables combine across active launch options. "
      : "") +
    `Only continue without reviewing the ${importItems} if you trust the source.`

  return {
    state: state.get(),
    launchOptions,
    environmentVariableMerges,
    hasGlobalOptions,
    defaultWarning,
    importItems,
    warning,
    loading: context.get("loading"),
    error: context.get("error"),
    canSubmit: state.matches("reviewing") && canImport(service),
    pendingConfirmation: state.matches("confirmingSkipReview")
      ? {
          type: "skipReview" as const,
          title: both ? "Add entire recipe?" : `Add all ${importItems}?`,
          description: warning,
        }
      : null,
    open: (recipe: RecipeInput) => send({ type: "OPEN", recipe }),
    requestAddAllWithoutReview: () =>
      send({ type: "REQUEST_ADD_ALL_WITHOUT_REVIEW" }),
    submit: () =>
      send({ type: "SUBMIT", confirmationId, reviewed: launchOptions }),
    ...connectConfirmation(confirmationId, ({ type, confirmationId }) =>
      send(
        type === "CANCEL"
          ? { type, confirmationId }
          : { type, confirmationId, reviewed: launchOptions },
      ),
    ),
  }
}
