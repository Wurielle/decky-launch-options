import { createMachine, type Params, type Service } from "@zag-js/core"
import type {
  Notification,
  PlatformAdapter,
  StoreAdapter,
  StoreAppSnapshot,
} from "../adapters/index.ts"
import type { createLaunchOptionsSyncService } from "../launch-options-sync-service.ts"
import type { PreferencesStore } from "../preferences-store.ts"
import type { SettingsService } from "../settings-service.ts"
import {
  type ConfirmationEvent,
  connectConfirmation,
  matchesConfirmation,
} from "./confirmation.ts"
import type { LaunchOption } from "../shared.ts"
import {
  countActiveLaunchOptions,
  toHierarchicalLaunchOptions,
  type LaunchOptionScope,
} from "../utils/launch-options.ts"

type Confirmation =
  | { type: "renameGroup"; group: string; nextGroup: string }
  | {
      type: "deleteOption"
      id: string
      name: string
      valueId: string
      ids: string[]
    }
  | { type: "deleteGroup"; group: string; ids: string[] }
  | { type: "deleteAllBackups" }

type Schema = {
  props: {
    settings: SettingsService
    store: StoreAdapter
    platform: PlatformAdapter
    sync: ReturnType<typeof createLaunchOptionsSyncService>
    preferences: PreferencesStore
    appId: string
    /** Set to false when the host owns loading, retries and error feedback. */
    loadSettings?: boolean
    onNotify?: (notification: Notification) => void
  }
  state: "loading" | "ready" | "applying"
  guard: "available"
  context: {
    confirmationId: number
    snapshot: StoreAppSnapshot | null
    revision: number
    tab: string
    pending: Confirmation | null
  }
  event:
    | { type: "SETTINGS_READY" }
    | { type: "SNAPSHOT"; snapshot: StoreAppSnapshot }
    | { type: "SELECT_TAB"; tab: string }
    | { type: "TOGGLE_OPTION"; id: string; value: boolean }
    | {
        type: "SELECT_VALUE_ID"
        valueId: string
        id: string
        scope: LaunchOptionScope
      }
    | { type: "SET_ORIGINAL" | "SET_OVERRIDE"; value: string }
    | {
        type: "SET_DISABLE_AUTO_MANAGE" | "SET_OVERRIDE_ENABLED"
        value: boolean
      }
    | { type: "RENAME_GROUP"; group: string; nextGroup: string }
    | { type: "DUPLICATE_OPTION" | "REQUEST_DELETE_OPTION"; id: string }
    | { type: "REQUEST_DELETE_GROUP"; group: string }
    | { type: "REQUEST_DELETE_ALL_BACKUPS" }
    | ConfirmationEvent
    | { type: "APPLY" | "REVERT" | "RESET" | "BROWSE_OVERRIDE" }
    | { type: "FINISHED"; notification?: Notification }
    | { type: "ERROR"; notification: Notification }
  action: "receive" | "selectTab" | "edit" | "request" | "clear" | "notify"
  effect: "subscribe" | "execute"
}

type Inputs = Pick<Service<Schema>, "prop" | "context">

function profileKey({ prop }: Inputs) {
  return prop("store").toProfileKey(prop("appId"))
}

function controls(inputs: Inputs) {
  const { prop, context } = inputs
  const { capabilities, autoManageScopes } = prop("store")
  const { actions } = prop("settings")
  const key = profileKey(inputs)
  const snapshot = context.get("snapshot")
  const scope = autoManageScopes.find(
    (item) => item.id === snapshot?.autoManageScopeId,
  )
  const disabled =
    capabilities.autoManage && actions.getAppDisableAutoManageLaunchOptions(key)
  const automatic =
    capabilities.autoManage &&
    !disabled &&
    !!scope &&
    prop("preferences").state.autoManageByScope[scope.id]
  const authoritative =
    !!snapshot?.isAuthoritative && snapshot.status !== "loading"
  const canManuallyChange =
    authoritative &&
    !automatic &&
    (capabilities.manualApply || capabilities.revert || capabilities.reset)
  const original = actions.getAppOriginalLaunchOptions(key)
  return {
    capabilities,
    profileKey: key,
    waitingForApp: !snapshot || snapshot.status === "loading",
    currentCommand: snapshot?.currentCommand ?? "",
    originalLaunchOptions: capabilities.originalLaunchOptions ? original : "",
    disableAutoManage: disabled,
    overrideCommandEnabled:
      capabilities.overrideCommand && actions.getAppOverrideCommandEnabled(key),
    overrideCommand: capabilities.overrideCommand
      ? actions.getAppOverrideCommand(key)
      : "",
    canBrowseOverride:
      capabilities.overrideCommand &&
      !!prop("platform").pickFile &&
      prop("platform").canPickFile !== false,
    canManuallyChange,
    showApply:
      capabilities.manualApply &&
      authoritative &&
      snapshot?.status === "unmanaged",
    showRevert: capabilities.revert && !!original,
    showReset:
      capabilities.reset &&
      authoritative &&
      snapshot?.status === "managed" &&
      snapshot.isExactManagedCommand &&
      !original.trim(),
    scopeLabel: scope?.label,
    showInactiveAutoManageWarning:
      capabilities.autoManage &&
      canManuallyChange &&
      snapshot?.status === "unmanaged" &&
      !!scope,
  }
}

const builtInTabs = new Set(["local", "global", "__advanced"])

// Keep ordinary group IDs stable. Escape the prefix itself so even a group
// named "group:local" is distinct from a group named "local".
function groupTabId(group: string) {
  return builtInTabs.has(group) ||
    group.startsWith("group:") ||
    group in Object.prototype
    ? `group:${group}`
    : group
}

function validTab(tab: string, options: LaunchOption[]) {
  return builtInTabs.has(tab) ||
    options.some((item) => item.group && groupTabId(item.group) === tab)
    ? tab
    : "local"
}

function optionLists(inputs: Service<Schema>) {
  const { prop, send } = inputs
  const key = profileKey(inputs)
  const { store, actions } = prop("settings")
  const options = store.state.launchOptions
  const { launchOptionSort, useHierarchy, showCommands } =
    prop("preferences").state
  const globalIds = new Set(
    options
      .filter((item) => item.enableGlobally && item.valueId)
      .map((item) => item.valueId),
  )
  const groups = [
    ...new Set(options.map((item) => item.group).filter(Boolean)),
  ].sort((a, b) => a.localeCompare(b))
  const checked = (item: LaunchOption) =>
    actions.getAppLaunchOptionState(key, item.id)
  const count = (items: LaunchOption[]) =>
    countActiveLaunchOptions(items, key, actions.getAppLaunchOptionState)

  function rows(items: LaunchOption[]) {
    const hierarchy = toHierarchicalLaunchOptions(
      items,
      useHierarchy,
      launchOptionSort,
      key,
      actions.getAppLaunchOptionState,
    )
    const seen = new Set<string>()
    return hierarchy.flatMap((row) => {
      const { launchOption } = row
      const { valueId } = launchOption
      if (valueId && seen.has(valueId)) return []
      seen.add(valueId)
      // Dropdown choices follow creation order, independent of the row sort.
      const choices = valueId
        ? items.filter((item) => item.valueId === valueId).reverse()
        : []
      const selectedOption = choices.find(checked)
      return [
        {
          ...row,
          isChecked: checked(launchOption),
          choices,
          selectedOption,
          selectedId: selectedOption?.id ?? choices[0]?.id ?? launchOption.id,
        },
      ]
    })
  }
  function partition(group: string) {
    const local: LaunchOption[] = [],
      global: LaunchOption[] = []
    for (const item of options) {
      if ((item.group || "") !== group) continue
      const isGlobal = item.valueId
        ? globalIds.has(item.valueId)
        : item.enableGlobally
      if (isGlobal) global.push(item)
      else local.push(item)
    }
    return { local, global }
  }
  const { local, global } = partition("")
  const tabCounts: Record<string, number> = {
    local:
      count(local) +
      Number(
        prop("store").capabilities.originalLaunchOptions &&
          !!actions.getAppOriginalLaunchOptions(key),
      ),
    global: count(global),
  }
  const groupedItems = Object.fromEntries(
    groups.map((group) => {
      const { local, global } = partition(group)
      tabCounts[groupTabId(group)] = count([...local, ...global])
      return [group, { local: rows(local), global: rows(global) }] as const
    }),
  )
  const groupSectionOrder: LaunchOptionScope[] = launchOptionSort.startsWith(
    "global",
  )
    ? ["global", "local"]
    : ["local", "global"]
  return {
    groups,
    groupTabId,
    localItems: rows(local),
    globalItems: rows(global),
    groupedItems,
    tabCounts,
    groupSectionOrder,
    showCommands,
    // Capture the rendered scope. A menu callback can outlive an optimistic
    // change that moved its row between Local and Global.
    selectValueId: (valueId: string, id: string) =>
      send({
        type: "SELECT_VALUE_ID",
        valueId,
        id,
        scope: globalIds.has(valueId) ? "global" : "local",
      }),
  }
}

function failure(title: string, error: unknown): Notification {
  return {
    tone: "error",
    title,
    body: error instanceof Error ? error.message : String(error),
  }
}

function edit(params: Params<Schema>) {
  const { prop, context, event, send } = params
  const { actions, store, flush } = prop("settings")
  const { capabilities } = prop("store")
  const key = profileKey(params)
  const options = store.state.launchOptions
  switch (event.type) {
    case "TOGGLE_OPTION":
      actions.setAppLaunchOptionState(key, event.id, event.value)
      break
    case "SELECT_VALUE_ID": {
      const siblings = options.filter((item) => item.valueId === event.valueId)
      const scope = siblings.some((item) => item.enableGlobally)
        ? "global"
        : "local"
      if (
        !event.valueId ||
        scope !== event.scope ||
        !siblings.some((item) => item.id === event.id)
      )
        return
      actions.setAppValueIdState(
        key,
        event.valueId,
        event.id,
        event.scope === "global",
      )
      break
    }
    case "DUPLICATE_OPTION":
      actions.duplicateLaunchOption(event.id)
      break
    case "SET_ORIGINAL":
      if (!capabilities.originalLaunchOptions) return
      actions.setAppOriginalLaunchOptions(key, event.value)
      break
    case "SET_DISABLE_AUTO_MANAGE":
      if (!capabilities.autoManage) return
      actions.setAppDisableAutoManageLaunchOptions(key, event.value)
      break
    case "SET_OVERRIDE_ENABLED":
      if (!capabilities.overrideCommand) return
      actions.setAppOverrideCommandEnabled(key, event.value)
      break
    case "SET_OVERRIDE":
      if (!capabilities.overrideCommand) return
      actions.setAppOverrideCommand(key, event.value)
      break
    case "CONFIRM": {
      const pending = context.get("pending")
      if (!pending || pending.type === "deleteAllBackups") return
      if (pending.type === "renameGroup") {
        if (!options.some((item) => item.group === pending.group)) return
        actions.updateLaunchOptionsGroup(pending.group, pending.nextGroup)
        context.set(
          "tab",
          pending.nextGroup ? groupTabId(pending.nextGroup) : "local",
        )
      } else {
        // Exclude siblings added or moved since the dialog opened.
        const targets = options.filter(
          (item) =>
            pending.ids.includes(item.id) &&
            (pending.type === "deleteGroup"
              ? item.group === pending.group
              : item.valueId === pending.valueId),
        )
        if (!targets.length) return
        actions.deleteLaunchOptionsByIds(
          targets.map((item) => item.id),
          pending.type === "deleteOption"
            ? { valueId: pending.valueId }
            : { group: pending.group },
        )
      }
      break
    }
    default:
      return
  }
  void flush().catch((error) =>
    send({
      type: "ERROR",
      notification: failure("Failed to save launch options", error),
    }),
  )
}

function request({ prop, context, event }: Params<Schema>) {
  context.set("confirmationId", (id) => id + 1)
  const options = prop("settings").store.state.launchOptions
  if (
    event.type === "RENAME_GROUP" &&
    event.group &&
    options.some((item) => item.group === event.group)
  ) {
    context.set("pending", {
      type: "renameGroup",
      group: event.group,
      nextGroup: event.nextGroup,
    })
  } else if (event.type === "REQUEST_DELETE_GROUP" && event.group) {
    const ids = options
      .filter((item) => item.group === event.group)
      .map((item) => item.id)
    if (ids.length)
      context.set("pending", { type: "deleteGroup", group: event.group, ids })
  } else if (event.type === "REQUEST_DELETE_OPTION") {
    const option = options.find((item) => item.id === event.id)
    if (!option) return
    const { id, name, valueId } = option
    const ids = valueId
      ? options
          .filter((item) => item.valueId === valueId)
          .map((item) => item.id)
      : [id]
    context.set("pending", { type: "deleteOption", id, name, valueId, ids })
  } else if (
    event.type === "REQUEST_DELETE_ALL_BACKUPS" &&
    prop("store").capabilities.backups
  ) {
    context.set("pending", { type: "deleteAllBackups" })
  }
}

function execute(params: Params<Schema>) {
  const { prop, context, send, event } = params
  const key = profileKey(params)
  const snapshot = context.get("snapshot")
  const settings = prop("settings")
  let active = true
  async function run(): Promise<Notification | undefined> {
    if (event.type === "CONFIRM") {
      context.set("pending", null)
      await settings.deleteAllBackups(key)
      return {
        tone: "success",
        title: "Deleted original launch options backups",
      }
    }
    if (event.type === "BROWSE_OVERRIDE") {
      const platform = prop("platform")
      const path = await platform.pickFile?.()
      if (active && path && prop("store").capabilities.overrideCommand) {
        settings.actions.setAppOverrideCommand(
          key,
          platform.formatExecutablePath(path),
        )
        await settings.flush()
      }
      return
    }
    if (!snapshot) return
    const sync = prop("sync")
    if (event.type === "APPLY") {
      const result = await sync.applyManagedCommand(snapshot)
      if (!result) return
      return result.launcherReady
        ? {
            tone: "success",
            title: "Applied DLO command",
            body: result.currentLaunchOptions,
          }
        : {
            tone: "error",
            title: "DLO command not applied",
            body: "The DLO launcher script is missing.",
          }
    }
    if (event.type !== "RESET" && event.type !== "REVERT") return
    const reset = event.type === "RESET"
    const command = reset
      ? await sync.resetToEmpty(snapshot)
      : await sync.revertToOriginal(snapshot)
    return {
      tone: "success",
      title: reset ? "App launch options reset" : "App launch options reverted",
      body: command || "(empty)",
    }
  }
  const finish = (notification?: Notification) => {
    if (active) send({ type: "FINISHED", notification })
  }
  void run().then(finish, (error) => {
    const title =
      event.type === "APPLY"
        ? "Failed to apply DLO command"
        : event.type === "CONFIRM"
          ? "Failed to delete backups"
          : event.type === "BROWSE_OVERRIDE"
            ? "Failed to browse for override command"
            : "Failed to restore app launch options"
    finish(failure(title, error))
  })
  return () => {
    active = false
  }
}

export const appLaunchOptionsMachine = createMachine<Schema>({
  initialState: () => "loading",
  context: ({ bindable }) => ({
    confirmationId: bindable(() => ({ defaultValue: 0 })),
    snapshot: bindable<StoreAppSnapshot | null>(() => ({
      defaultValue: null,
      sync: true,
    })),
    revision: bindable(() => ({ defaultValue: 0 })),
    tab: bindable(() => ({ defaultValue: "local" })),
    pending: bindable<Confirmation | null>(() => ({ defaultValue: null })),
  }),
  effects: ["subscribe"],
  on: {
    SNAPSHOT: [
      {
        guard: ({ event }) => event.snapshot.status === "loading",
        actions: ["receive", "clear"],
      },
      { actions: ["receive"] },
    ],
    ERROR: { actions: ["notify"] },
    CANCEL: { guard: matchesConfirmation, actions: ["clear"] },
  },
  states: {
    loading: {
      on: { SETTINGS_READY: { target: "ready" } },
    },
    ready: {
      on: {
        SELECT_TAB: { guard: "available", actions: ["selectTab"] },
        TOGGLE_OPTION: { guard: "available", actions: ["edit"] },
        SELECT_VALUE_ID: { guard: "available", actions: ["edit"] },
        DUPLICATE_OPTION: { guard: "available", actions: ["edit"] },
        SET_ORIGINAL: { guard: "available", actions: ["edit"] },
        SET_DISABLE_AUTO_MANAGE: { guard: "available", actions: ["edit"] },
        SET_OVERRIDE_ENABLED: { guard: "available", actions: ["edit"] },
        SET_OVERRIDE: { guard: "available", actions: ["edit"] },
        RENAME_GROUP: { guard: "available", actions: ["request"] },
        REQUEST_DELETE_OPTION: { guard: "available", actions: ["request"] },
        REQUEST_DELETE_GROUP: { guard: "available", actions: ["request"] },
        REQUEST_DELETE_ALL_BACKUPS: {
          guard: "available",
          actions: ["request"],
        },
        CONFIRM: [
          {
            guard: (params) =>
              matchesConfirmation(params) &&
              params.context.get("pending")?.type === "deleteAllBackups" &&
              params.prop("store").capabilities.backups,
            target: "applying",
          },
          { guard: matchesConfirmation, actions: ["edit", "clear"] },
        ],
        APPLY: {
          guard: (params) =>
            !!params.guard("available") && controls(params).showApply,
          target: "applying",
        },
        REVERT: {
          guard: (params) => {
            const { showRevert, canManuallyChange } = controls(params)
            return (
              !!params.guard("available") && showRevert && canManuallyChange
            )
          },
          target: "applying",
        },
        RESET: {
          guard: (params) => {
            const { showReset, canManuallyChange } = controls(params)
            return !!params.guard("available") && showReset && canManuallyChange
          },
          target: "applying",
        },
        BROWSE_OVERRIDE: {
          guard: (params) =>
            !!params.guard("available") && controls(params).canBrowseOverride,
          target: "applying",
        },
      },
    },
    applying: {
      effects: ["execute"],
      on: {
        FINISHED: { target: "ready", actions: ["notify"] },
      },
    },
  },
  implementations: {
    guards: { available: ({ context }) => !context.get("pending") },
    effects: {
      execute,
      subscribe(params) {
        const { prop, context, send } = params
        const appId = prop("appId")
        const key = profileKey(params)
        const refresh = () => context.set("revision", (n) => n + 1)
        const stopPreferences = prop("preferences").subscribe(refresh)
        const settings = prop("settings")
        // Settings unlock the editor even if Steam never answers. Only live
        // command operations require an authoritative app snapshot.
        let waitingForSettings = !settings.persisted()
        const stopSettings = settings.store.subscribe(({ currentVal }) => {
          context.set("tab", (tab) => validTab(tab, currentVal.launchOptions))
          const pending = context.get("pending")
          if (
            pending &&
            "group" in pending &&
            !currentVal.launchOptions.some(
              (item) => item.group === pending.group,
            )
          )
            context.set("pending", null)
          if (waitingForSettings && settings.persisted()) {
            waitingForSettings = false
            send({ type: "SETTINGS_READY" })
          }
          refresh()
        })
        if (!waitingForSettings) send({ type: "SETTINGS_READY" })
        else if (prop("loadSettings") !== false)
          void settings.load().catch((error) =>
            send({
              type: "ERROR",
              notification: failure("Failed to load settings", error),
            }),
          )
        let stopApp: (() => void) | undefined
        try {
          stopApp = prop("store").subscribeApp(appId, (snapshot) => {
            if (snapshot.appId !== appId || snapshot.profileKey !== key) return
            send({ type: "SNAPSHOT", snapshot })
          })
        } catch (error) {
          send({
            type: "ERROR",
            notification: failure("Failed to load app launch options", error),
          })
        }
        return () => {
          stopPreferences()
          stopSettings()
          stopApp?.()
        }
      },
    },
    actions: {
      receive: ({ context, event }) => context.set("snapshot", event.snapshot),
      selectTab: ({ context, event, prop }) =>
        context.set(
          "tab",
          validTab(event.tab, prop("settings").store.state.launchOptions),
        ),
      edit,
      request,
      clear: ({ context }) => context.set("pending", null),
      notify: ({ prop, event }) => {
        if (event.notification) prop("onNotify")?.(event.notification)
      },
    },
  },
})

export function connect(service: Service<Schema>) {
  const { state, context, send } = service
  return {
    state: state.get(),
    activeTab: context.get("tab"),
    pendingConfirmation: context.get("pending"),
    snapshot: context.get("snapshot"),
    ...controls(service),
    ...optionLists(service),
    selectTab: (tab: string) => send({ type: "SELECT_TAB", tab }),
    toggleOption: (id: string, value: boolean) =>
      send({ type: "TOGGLE_OPTION", id, value }),
    duplicateOption: (id: string) => send({ type: "DUPLICATE_OPTION", id }),
    setOriginalLaunchOptions: (value: string) =>
      send({ type: "SET_ORIGINAL", value }),
    setDisableAutoManage: (value: boolean) =>
      send({ type: "SET_DISABLE_AUTO_MANAGE", value }),
    setOverrideCommandEnabled: (value: boolean) =>
      send({ type: "SET_OVERRIDE_ENABLED", value }),
    setOverrideCommand: (value: string) =>
      send({ type: "SET_OVERRIDE", value }),
    renameGroup: (group: string, nextGroup: string) =>
      send({ type: "RENAME_GROUP", group, nextGroup }),
    requestDeleteOption: (id: string) =>
      send({ type: "REQUEST_DELETE_OPTION", id }),
    requestDeleteGroup: (group: string) =>
      send({ type: "REQUEST_DELETE_GROUP", group }),
    requestDeleteAllBackups: () => send({ type: "REQUEST_DELETE_ALL_BACKUPS" }),
    ...connectConfirmation(context.get("confirmationId"), send),
    apply: () => send({ type: "APPLY" }),
    revert: () => send({ type: "REVERT" }),
    reset: () => send({ type: "RESET" }),
    browseOverride: () => send({ type: "BROWSE_OVERRIDE" }),
  }
}
