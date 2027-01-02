import { createMachine, type Params, type Service } from "@zag-js/core"
import { isEqual } from "es-toolkit"
import type {
  Notification,
  PlatformAdapter,
  StoreAdapter,
  StoreAppSnapshot,
} from "../adapters/index.ts"
import type { createLaunchOptionsSyncService } from "../launch-options-sync-service.ts"
import type { PreferencesStore } from "../preferences-store.ts"
import type { SettingsService } from "../settings-service.ts"
import { createLaunchOptionActions } from "../settings/launch-option-actions.ts"
import { createProfileActions } from "../settings/profile-actions.ts"
import type { SetSettings } from "../settings/types.ts"
import {
  launchOptionTargets,
  launchOptionKey,
  visibleLaunchOptions,
  ownValue,
} from "../utils/settings.ts"
import {
  type ConfirmationEvent,
  connectConfirmation,
  matchesConfirmation,
} from "./confirmation.ts"
import type { LaunchOption, Settings } from "../shared.ts"
import { notificationName } from "./notification.ts"
import {
  effectiveLaunchOptionCommand,
  globalValueIds,
  isGlobalLaunchOption,
  resolveLaunchOptions,
  toHierarchicalLaunchOptions,
  launchOptionChildren,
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
  | { type: "resetSelection" }

type Pending = { dialog: Confirmation; targets: LaunchOption[] }

function stillReviewed({ dialog, targets }: Pending, options: LaunchOption[]) {
  if (dialog.type === "deleteAllBackups" || dialog.type === "resetSelection")
    return true
  // Rename applies to the whole group. Deletions only apply to the exact
  // records reviewed, so unrelated additions need not invalidate a dialog.
  if (dialog.type === "renameGroup")
    return isEqual(
      options.filter((item) => item.group === dialog.group),
      targets,
    )
  const ids = new Set(dialog.ids)
  return isEqual(
    options.filter((item) => ids.has(item.id)),
    targets,
  )
}

type Schema = {
  props: {
    settings: SettingsService
    store: StoreAdapter
    platform: PlatformAdapter
    sync: ReturnType<typeof createLaunchOptionsSyncService>
    preferences: PreferencesStore
    appId: string
    appName?: string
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
    pending: Pending | null
  }
  event:
    | { type: "SETTINGS_READY" }
    | { type: "SNAPSHOT"; snapshot: StoreAppSnapshot }
    | { type: "RESET_SELECTION" }
    | {
        type: "VISIBILITY"
        keys: Set<string>
        hide: boolean
        catalog: LaunchOption[]
        hidden: Settings["hiddenLaunchOptions"]
      }
    | { type: "SELECT_TAB"; tab: string }
    | {
        type: "TOGGLE_OPTION"
        id: string
        value: boolean
        rendered?: LaunchOption
      }
    | {
        type: "SELECT_VALUE_ID"
        valueId: string
        id: string
        scope: LaunchOptionScope
        targets?: LaunchOption[]
      }
    | { type: "SET_ORIGINAL" | "SET_OVERRIDE"; value: string }
    | {
        type: "SET_DISABLE_AUTO_MANAGE" | "SET_OVERRIDE_ENABLED"
        value: boolean
      }
    | {
        type: "RENAME_GROUP"
        group: string
        nextGroup: string
        targets?: LaunchOption[]
      }
    | {
        type: "DUPLICATE_OPTION" | "REQUEST_DELETE_OPTION"
        id: string
        targets?: LaunchOption[]
      }
    | { type: "REQUEST_DELETE_GROUP"; group: string; targets?: LaunchOption[] }
    | { type: "REQUEST_DELETE_ALL_BACKUPS" }
    | ConfirmationEvent
    | { type: "RESET" | "BROWSE_OVERRIDE" }
    | { type: "APPLY"; snapshot: StoreAppSnapshot | null }
    | { type: "REVERT"; snapshot: StoreAppSnapshot | null; original: string }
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
  const readOnly = !!prop("settings").isWritePending?.()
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
  const canRevert = capabilities.revert && capabilities.originalLaunchOptions
  const canApply =
    capabilities.manualApply &&
    (capabilities.originalLaunchOptions || !snapshot?.currentCommand)
  const canManuallyChange =
    !readOnly &&
    authoritative &&
    !automatic &&
    (canApply || canRevert || capabilities.reset)
  const original = actions.getAppOriginalLaunchOptions(key)
  const unmanaged = authoritative && snapshot?.status === "unmanaged"
  const automaticApplyPending = prop("sync").isAutomaticApplyPending(key)
  const showInactiveAutoManageWarning =
    capabilities.autoManage &&
    !!scope &&
    !!prop("settings").persisted() &&
    unmanaged &&
    !automaticApplyPending &&
    (automatic
      ? canApply && !readOnly && !capabilities.directCommand
      : canManuallyChange)
  return {
    capabilities,
    readOnly,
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
    automaticApplyPending,
    showApply: canApply && unmanaged,
    showRevert: canRevert && !!original,
    showReset:
      capabilities.reset &&
      authoritative &&
      snapshot?.status === "managed" &&
      snapshot.isExactManagedCommand &&
      !original.trim(),
    scopeLabel: scope?.label,
    showInactiveAutoManageWarning,
    inactiveMessage: !showInactiveAutoManageWarning
      ? ""
      : automatic
        ? "The DLO command is missing from this app's launch options."
        : `${scope.label} is off and the DLO command is not present in the app's launch options.`,
  }
}

export const activeViewId = "__active"
export const hiddenViewId = "__hidden"
const builtInTabs = new Set([
  hiddenViewId,
  activeViewId,
  "local",
  "global",
  "__advanced",
  "__presets",
])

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
  const catalog = store.state.launchOptions
  const hidden = store.state.hiddenLaunchOptions
  const options = visibleLaunchOptions(store.state)
  const hiddenKeys = new Set(hidden)
  const children = launchOptionChildren(catalog)
  const { launchOptionSort, useHierarchy, showCommands } =
    prop("preferences").state
  const globalIds = globalValueIds(options)
  const { checkedIds, activeOptions } = resolveLaunchOptions(
    options,
    ownValue(store.state.profiles, key),
  )
  const activeIds = new Set(activeOptions.map((item) => item.id))
  const groups = [
    ...new Set(options.map((item) => item.group).filter(Boolean)),
  ].sort((a, b) => a.localeCompare(b))
  const checked = (item: LaunchOption) => checkedIds.has(item.id)
  const active = (item: LaunchOption) => activeIds.has(item.id)
  const count = (items: LaunchOption[]) => items.filter(active).length

  function rows(items: LaunchOption[], hierarchyEnabled = useHierarchy) {
    const hierarchy = toHierarchicalLaunchOptions(
      items,
      hierarchyEnabled,
      launchOptionSort,
      active,
    )
    const byValueId = new Map<string, LaunchOption[]>()
    // Dropdown choices follow creation order, independent of the row sort.
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]
      if (!item.valueId) continue
      const siblings = byValueId.get(item.valueId) ?? []
      siblings.push(item)
      byValueId.set(item.valueId, siblings)
    }
    const seen = new Set<string>()
    return hierarchy.flatMap((row) => {
      const { launchOption } = row
      const { valueId } = launchOption
      if (valueId && seen.has(valueId)) return []
      seen.add(valueId)
      const choices = byValueId.get(valueId) ?? []
      const selectedOption = choices.find(checked)
      const option = selectedOption ?? launchOption
      return [
        {
          ...row,
          hasChildren: children.has(launchOptionKey(launchOption)),
          isChecked: checked(launchOption),
          isActive: active(option),
          command: active(option)
            ? effectiveLaunchOptionCommand(option, checked(option))
            : "",
          choices,
          selectedOption,
          // A selection on another tab (or no selection) leaves this picker
          // empty. The menu still needs a visible definition to act on.
          selectedId: valueId ? selectedOption?.id : launchOption.id,
          actionTargetId:
            selectedOption?.id ?? choices[0]?.id ?? launchOption.id,
        },
      ]
    })
  }
  function partition(group: string) {
    const local: LaunchOption[] = [],
      global: LaunchOption[] = []
    for (const item of options) {
      if ((item.group || "") !== group) continue
      if (isGlobalLaunchOption(item, globalIds)) global.push(item)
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
          !!actions.getAppOriginalLaunchOptions(key).trim(),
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
  // Source tabs partition the active commands, including Original in Local.
  tabCounts[activeViewId] = Object.values(tabCounts).reduce((a, b) => a + b, 0)
  const ungrouped = { local: rows(local), global: rows(global) }
  function activeItems(scope: LaunchOptionScope) {
    // Keep each group's sort and dropdown choices. Promote descendants when
    // an inactive parent disappears, without joining unrelated hierarchies.
    return ["", ...groups].flatMap((group) => {
      const items = group ? groupedItems[group] : ungrouped
      const parents: number[] = []
      return items[scope].flatMap((row) => {
        while (parents.length && parents[parents.length - 1] >= row.indentLevel)
          parents.pop()
        if (!row.isActive) return []
        const indentLevel = parents.length
        parents.push(row.indentLevel)
        return [{ ...row, indentLevel }]
      })
    })
  }
  const groupSectionOrder: LaunchOptionScope[] = launchOptionSort.startsWith(
    "global",
  )
    ? ["global", "local"]
    : ["local", "global"]
  function* descendants(root: string) {
    // Dropdowns can connect multiple branches. Visit each control once,
    // including visible intermediates on the way to hidden descendants.
    const keys = new Set([root])
    for (const key of keys) {
      if (key !== root) yield key
      children.get(key)?.forEach((child) => keys.add(child))
    }
  }
  function hasHiddenChildren(item: LaunchOption) {
    for (const child of descendants(launchOptionKey(item)))
      if (hiddenKeys.has(child)) return true
    return false
  }
  function setHidden(item: LaunchOption, hide: boolean, withChildren: boolean) {
    const root = launchOptionKey(item)
    const keys = new Set([root])
    if (withChildren) for (const child of descendants(root)) keys.add(child)
    send({ type: "VISIBILITY", keys, hide, catalog, hidden })
  }
  return {
    groups,
    groupTabId,
    hiddenItems: rows(
      catalog.filter((item) => hiddenKeys.has(launchOptionKey(item))),
      false,
    ).map((row) => ({
      ...row,
      hasHiddenChildren: hasHiddenChildren(row.launchOption),
    })),
    hideOption: (item: LaunchOption, withChildren = false) =>
      setHidden(item, true, withChildren),
    unhideOption: (item: LaunchOption, withChildren = false) =>
      setHidden(item, false, withChildren),
    localItems: ungrouped.local,
    globalItems: ungrouped.global,
    activeItems,
    groupedItems,
    tabCounts,
    groupSectionOrder,
    showCommands,
    // The edit-group modal can stay open across an external restore.
    renameGroup: (group: string, nextGroup: string) =>
      send({
        type: "RENAME_GROUP",
        group,
        nextGroup,
        targets: catalog.filter((item) => item.group === group),
      }),
    requestDeleteGroup: (group: string) =>
      send({
        type: "REQUEST_DELETE_GROUP",
        group,
        targets: options.filter((item) => item.group === group),
      }),
    toggleOption: (id: string, value: boolean) => {
      const rendered = options.find((item) => item.id === id)
      if (rendered && !rendered.valueId)
        send({ type: "TOGGLE_OPTION", id, value, rendered })
    },
    canEditOption: (id: string) => {
      // Decky can keep a menu after its rendered dropdown has rolled back.
      const targets = launchOptionTargets(options, id)
      return (
        targets.length > 0 &&
        isEqual(
          targets,
          launchOptionTargets(visibleLaunchOptions(store.state), id),
        )
      )
    },
    duplicateOption: (id: string) =>
      send({
        type: "DUPLICATE_OPTION",
        id,
        targets: launchOptionTargets(options, id),
      }),
    requestDeleteOption: (id: string) =>
      send({
        type: "REQUEST_DELETE_OPTION",
        id,
        targets: launchOptionTargets(options, id),
      }),
    // A menu can outlive a rollback that changes a command but keeps its ID.
    // Include siblings on other tabs because a global choice clears them too.
    selectValueId: (valueId: string, id: string) =>
      send({
        type: "SELECT_VALUE_ID",
        valueId,
        id,
        scope: globalIds.has(valueId) ? "global" : "local",
        targets: options.filter((item) => item.valueId === valueId),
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
  const { prop, context, event } = params
  const { update, store, isActive } = prop("settings")
  const notify = prop("onNotify")
  const { capabilities } = prop("store")
  const key = profileKey(params)
  // A synchronous listener can enqueue another save before this call returns.
  // Observe our own promise, including when the page has since unmounted.
  const save: SetSettings = (recipe) => {
    const failed = (error: unknown) => {
      if (isActive()) notify?.(failure("Failed to save launch options", error))
      return false
    }
    const snapshot = context.get("snapshot")
    if (
      event.type === "SET_DISABLE_AUTO_MANAGE" &&
      !event.value &&
      capabilities.applyOnEnable &&
      snapshot?.isAuthoritative &&
      snapshot.status === "unmanaged" &&
      prop("settings").actions.getAppDisableAutoManageLaunchOptions(key) &&
      prop("preferences").state.autoManageByScope[snapshot.autoManageScopeId]
    ) {
      void prop("sync")
        .applyAfterEnable(snapshot, () => {
          // A failed predecessor can replay this edit against an already
          // enabled profile. Only the transition that actually saved counts.
          let disabled = false
          return update((draft) => {
            disabled =
              ownValue(draft.profiles, key)?.disableAutoManageLaunchOptions ===
              true
            recipe(draft)
          }).then(() => disabled, failed)
        })
        .catch((error) => {
          if (isActive())
            notify?.(failure("Failed to apply DLO command", error))
        })
    } else void update(recipe).catch(failed)
  }
  const actions = {
    ...createLaunchOptionActions(save),
    ...createProfileActions(() => store.state, save),
  }
  const options = store.state.launchOptions
  switch (event.type) {
    case "VISIBILITY":
      save((draft) => {
        // A retained menu or a replay after rollback must never target a
        // different hierarchy, nor overwrite a newer visibility decision.
        if (
          !isEqual(event.catalog, draft.launchOptions) ||
          !isEqual(event.hidden, draft.hiddenLaunchOptions)
        )
          throw new Error("Launch options changed. Review them and try again.")
        const hidden = new Set(draft.hiddenLaunchOptions)
        for (const key of event.keys) {
          if (event.hide) hidden.add(key)
          else hidden.delete(key)
        }
        // Keep [] explicit so an adapter merging opaque metadata cannot
        // restore the last hidden key on save.
        draft.hiddenLaunchOptions = [...hidden]
      })
      break
    case "TOGGLE_OPTION": {
      const rendered =
        event.rendered ?? options.find((item) => item.id === event.id)
      if (rendered && !rendered.valueId)
        actions.setAppLaunchOptionState(key, event.id, event.value, rendered)
      break
    }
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
        event.targets ?? siblings,
      )
      break
    }
    case "DUPLICATE_OPTION":
      actions.duplicateLaunchOption(event.id, event.targets)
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
      const review = context.get("pending")
      if (!review || !stillReviewed(review, options)) return
      const { dialog: pending, targets } = review
      if (pending.type === "deleteAllBackups") return
      if (pending.type === "resetSelection") {
        actions.resetAppLaunchOptionSelection(key)
      } else if (pending.type === "renameGroup") {
        actions.updateLaunchOptionsGroup(
          pending.group,
          pending.nextGroup,
          targets,
        )
        context.set(
          "tab",
          pending.nextGroup ? groupTabId(pending.nextGroup) : "local",
        )
      } else {
        actions.deleteLaunchOptionsByIds(
          pending.ids,
          pending.type === "deleteOption"
            ? { valueId: pending.valueId }
            : { group: pending.group },
          targets,
        )
      }
      break
    }
    default:
      return
  }
}

function request({ prop, context, event }: Params<Schema>) {
  context.set("confirmationId", (id) => id + 1)
  const settings = prop("settings").store.state
  const options =
    event.type === "RENAME_GROUP"
      ? settings.launchOptions
      : visibleLaunchOptions(settings)
  if (event.type === "RESET_SELECTION") {
    context.set("pending", { dialog: { type: "resetSelection" }, targets: [] })
  } else if (
    event.type === "RENAME_GROUP" ||
    event.type === "REQUEST_DELETE_GROUP"
  ) {
    const { group } = event
    const targets = options.filter((item) => item.group === group)
    if (
      !group ||
      !targets.length ||
      (event.targets && !isEqual(event.targets, targets))
    )
      return
    const dialog: Confirmation =
      event.type === "RENAME_GROUP"
        ? { type: "renameGroup", group, nextGroup: event.nextGroup }
        : { type: "deleteGroup", group, ids: targets.map((item) => item.id) }
    context.set("pending", { dialog, targets })
  } else if (event.type === "REQUEST_DELETE_OPTION") {
    const targets = launchOptionTargets(options, event.id)
    const option = targets.find((item) => item.id === event.id)
    if (!option || (event.targets && !isEqual(event.targets, targets))) return
    const { id, name, valueId } = option
    const ids = targets.map((item) => item.id)
    context.set("pending", {
      dialog: { type: "deleteOption", id, name, valueId, ids },
      targets,
    })
  } else if (
    event.type === "REQUEST_DELETE_ALL_BACKUPS" &&
    prop("store").capabilities.backups
  ) {
    context.set("pending", {
      dialog: { type: "deleteAllBackups" },
      targets: [],
    })
  }
}

function execute(params: Params<Schema>) {
  const { prop, context, send, event } = params
  const key = profileKey(params)
  const snapshot =
    event.type === "REVERT" || event.type === "APPLY"
      ? event.snapshot
      : context.get("snapshot")
  const settings = prop("settings")
  let active = true
  async function run(): Promise<Notification | undefined> {
    if (event.type === "CONFIRM") {
      const name = notificationName(prop("appName")) ?? "this app"
      context.set("pending", null)
      await settings.deleteAllBackups(key)
      return {
        tone: "success",
        title: "Deleted original launch options backups",
        body: `All original launch options backups for ${name} have been deleted.`,
      }
    }
    if (event.type === "BROWSE_OVERRIDE") {
      const platform = prop("platform")
      const path = await platform.pickFile?.()
      if (active && path && prop("store").capabilities.overrideCommand) {
        const command = platform.formatExecutablePath(path)
        await settings.update((draft) => {
          createProfileActions(
            () => draft,
            (recipe) => recipe(draft),
          ).setAppOverrideCommand(key, command)
        })
      }
      return
    }
    // A retained Apply callback must authorize only the command it displayed.
    // Sync also rechecks the live command after waiting for queued operations.
    if (event.type === "APPLY" && !isEqual(snapshot, context.get("snapshot")))
      throw new Error(
        "App launch options changed. Review them before applying.",
      )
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
      : await sync.revertToOriginal(snapshot, event.original)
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
    const notification = failure(title, error)
    if (active) finish(notification)
    else if (settings.isActive()) prop("onNotify")?.(notification)
  })
  return () => {
    active = false
  }
}

export const appLaunchOptionsMachine = createMachine<Schema>({
  initialState: () => "loading",
  context: ({ bindable, prop }) => ({
    confirmationId: bindable(() => ({ defaultValue: 0, sync: true })),
    snapshot: bindable<StoreAppSnapshot | null>(() => ({
      defaultValue: null,
      sync: true,
    })),
    revision: bindable(() => ({ defaultValue: 0 })),
    tab: bindable(() => ({
      defaultValue:
        prop("preferences").state.defaultTab === "active"
          ? activeViewId
          : "local",
      sync: true,
    })),
    pending: bindable<Pending | null>(() => ({
      defaultValue: null,
      sync: true,
    })),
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
        RESET_SELECTION: { guard: "available", actions: ["request"] },
        VISIBILITY: { guard: "available", actions: ["edit"] },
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
              params.context.get("pending")?.dialog.type ===
                "deleteAllBackups" &&
              params.prop("store").capabilities.backups,
            target: "applying",
          },
          { guard: matchesConfirmation, actions: ["edit", "clear"] },
        ],
        APPLY: {
          guard: (params) => {
            const { readOnly, showApply, automaticApplyPending } =
              controls(params)
            return (
              !!params.guard("available") &&
              !readOnly &&
              showApply &&
              !automaticApplyPending
            )
          },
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
        const settings = prop("settings")
        if (!settings.isActive()) return
        let active = true
        const appId = prop("appId")
        const key = profileKey(params)
        const refresh = () => context.set("revision", (n) => n + 1)
        const stopPreferences = prop("preferences").subscribe(refresh)
        const stopAutomatic = prop("sync").subscribeAutomaticApply(
          (changed) => {
            if (changed === undefined || changed === key) refresh()
          },
        )
        const stopReadOnly = settings.readOnly?.subscribe(refresh)
        // Settings unlock the editor even if Steam never answers. Only live
        // command operations require an authoritative app snapshot.
        let waitingForSettings = !settings.persisted()
        const stopSettings = settings.store.subscribe(({ currentVal }) => {
          const tab = context.get("tab")
          if (validTab(tab, visibleLaunchOptions(currentVal)) !== tab)
            context.set("tab", "local")
          const pending = context.get("pending")
          if (pending && !stillReviewed(pending, currentVal.launchOptions))
            context.set("pending", null)
          if (waitingForSettings && settings.persisted()) {
            waitingForSettings = false
            send({ type: "SETTINGS_READY" })
          }
          refresh()
        })
        if (!waitingForSettings) send({ type: "SETTINGS_READY" })
        else if (prop("loadSettings") !== false)
          void settings.load().catch((error) => {
            if (!active || !settings.isActive()) return
            send({
              type: "ERROR",
              notification: failure("Failed to load settings", error),
            })
          })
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
          active = false
          stopPreferences()
          stopAutomatic()
          stopReadOnly?.()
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
          validTab(
            event.tab,
            visibleLaunchOptions(prop("settings").store.state),
          ),
        ),
      edit,
      request,
      clear: ({ context }) => context.set("pending", null),
      notify: ({ prop, event }) => {
        if (event.notification && prop("settings").isActive())
          prop("onNotify")?.(event.notification)
      },
    },
  },
})

export function connect(service: Service<Schema>) {
  const { state, context, send } = service
  const snapshot = context.get("snapshot")
  const view = controls(service)
  return {
    state: state.get(),
    activeTab: context.get("tab"),
    pendingConfirmation: context.get("pending")?.dialog ?? null,
    snapshot,
    ...view,
    ...optionLists(service),
    selectTab: (tab: string) => send({ type: "SELECT_TAB", tab }),
    resetSelection: () => send({ type: "RESET_SELECTION" }),
    setOriginalLaunchOptions: (value: string) =>
      send({ type: "SET_ORIGINAL", value }),
    setDisableAutoManage: (value: boolean) =>
      send({ type: "SET_DISABLE_AUTO_MANAGE", value }),
    setOverrideCommandEnabled: (value: boolean) =>
      send({ type: "SET_OVERRIDE_ENABLED", value }),
    setOverrideCommand: (value: string) =>
      send({ type: "SET_OVERRIDE", value }),
    requestDeleteAllBackups: () => send({ type: "REQUEST_DELETE_ALL_BACKUPS" }),
    ...connectConfirmation(context.get("confirmationId"), send),
    apply: () => send({ type: "APPLY", snapshot }),
    revert: () =>
      send({ type: "REVERT", snapshot, original: view.originalLaunchOptions }),
    reset: () => send({ type: "RESET" }),
    browseOverride: () => send({ type: "BROWSE_OVERRIDE" }),
  }
}
