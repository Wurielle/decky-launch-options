import type { WritableDraft } from "immer"
import { isEqual } from "es-toolkit"
import { v4 as uuid } from "uuid"
import {
  defaultEnvironmentVariableMerges,
  environmentVariableMergeFactory,
  type LaunchOption,
  type Profile,
  profileFactory,
  type Settings,
  type StoredSettings,
} from "../shared.ts"

// Adapter keys and imported IDs are opaque, including Object.prototype names.
export function ownValue<T>(
  record: Record<string, T> | undefined,
  key: string,
) {
  return record && Object.prototype.hasOwnProperty.call(record, key)
    ? record[key]
    : undefined
}

export function getOrCreateProfile(
  draft: WritableDraft<Settings>,
  key: string,
) {
  const existing = ownValue(draft.profiles, key)
  if (existing) return existing
  const profile = profileFactory()
  // Computed properties define own data even for "__proto__". Assignment
  // through an Immer draft would invoke the inherited setter for that key.
  draft.profiles = { ...draft.profiles, [key]: profile }
  return profile
}

// Never stringify an invalid ID into the same route as a real string ID.
// Retain the first valid occurrence and give every damaged row its own ID.
function repairStoredIds<T extends { id: string }>(
  items: T[],
  migrated?: Map<string, string | null>,
) {
  const reserved = new Set(items.map((item) => item.id))
  const seen = new Set<string>()
  return items.map((item) => {
    const id = item.id
    if (typeof id === "string" && id && !seen.has(id)) {
      seen.add(id)
      return item
    }
    let replacement = uuid()
    while (reserved.has(replacement)) replacement = uuid()
    reserved.add(replacement)
    // Older imports accepted numbers and booleans. JSON profile keys are
    // strings, so a genuine string ID has first claim regardless of row order.
    if (
      migrated &&
      (typeof id === "number" || typeof id === "boolean") &&
      !reserved.has(String(id))
    ) {
      const key = String(id)
      // Multiple damaged rows are repairable unless a saved choice needs
      // that key. Never guess which command the user meant to select.
      migrated.set(key, migrated.has(key) ? null : replacement)
    }
    return { ...item, id: replacement }
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

// Older profiles can omit fields. Reject malformed entries before a read
// can replace a usable recovery snapshot or become editable.
function validProfile(profile: unknown) {
  if (!isRecord(profile)) return false
  const {
    state,
    originalLaunchOptions,
    overrideCommand,
    overrideCommandEnabled,
    disableAutoManageLaunchOptions,
  } = profile
  return (
    (state === undefined ||
      (isRecord(state) &&
        Object.values(state).every((value) => typeof value === "boolean"))) &&
    (originalLaunchOptions === undefined ||
      typeof originalLaunchOptions === "string") &&
    (overrideCommand === undefined || typeof overrideCommand === "string") &&
    (overrideCommandEnabled === undefined ||
      typeof overrideCommandEnabled === "boolean") &&
    (disableAutoManageLaunchOptions === undefined ||
      typeof disableAutoManageLaunchOptions === "boolean")
  )
}

export function normalizeSettings(
  nextSettings?: StoredSettings | null,
): Settings {
  const environmentVariableMerges =
    nextSettings?.environmentVariableMerges ??
    nextSettings?.envVariableMerges ??
    defaultEnvironmentVariableMerges

  if (
    (nextSettings != null && !isRecord(nextSettings)) ||
    (nextSettings?.profiles != null &&
      (!isRecord(nextSettings.profiles) ||
        !Object.values(nextSettings.profiles).every(validProfile))) ||
    (nextSettings?.hiddenLaunchOptions !== undefined &&
      (!Array.isArray(nextSettings.hiddenLaunchOptions) ||
        !nextSettings.hiddenLaunchOptions.every(
          (key) => typeof key === "string",
        ))) ||
    !Array.isArray(nextSettings?.launchOptions ?? []) ||
    !Array.isArray(environmentVariableMerges)
  )
    throw new Error(
      "Invalid settings file. Check the restored library before editing.",
    )

  const migrated = new Map<string, string | null>()
  const launchOptions = repairStoredIds(
    nextSettings?.launchOptions ?? [],
    migrated,
  )
  const profiles = { ...nextSettings?.profiles }
  if (migrated.size) {
    for (const [key, profile] of Object.entries(profiles)) {
      const state = { ...profile.state }
      for (const [oldId, id] of migrated) {
        const value = ownValue(state, oldId)
        if (value === undefined) continue
        if (id === null)
          throw new Error(
            `Invalid settings file. Multiple launch options share saved ID "${oldId}".`,
          )
        state[id] = value
        delete state[oldId]
      }
      profiles[key] = { ...profile, state }
    }
  }
  return {
    profiles,
    ...(nextSettings?.hiddenLaunchOptions && {
      hiddenLaunchOptions: nextSettings.hiddenLaunchOptions,
    }),
    launchOptions: launchOptions.map((item) => ({
      ...item,
      name: item.name ?? "",
      on: typeof item.on === "string" ? item.on : "",
      off: typeof item.off === "string" ? item.off : "",
      enableGlobally: !!item.enableGlobally,
      group: typeof item.group === "string" ? item.group : "",
      valueId: item.valueId || "",
      valueName: item.valueName || "",
      fallbackValue: !!item.fallbackValue,
      priority: item.priority || 0,
    })),
    environmentVariableMerges: repairStoredIds(environmentVariableMerges).map(
      (item) => environmentVariableMergeFactory(item),
    ),
  }
}

// A shared catalog can be present before this account has migrated any
// profiles. Accept equivalent catalogs regardless of JSON property order.
export function mergeAccountSettings(
  current: StoredSettings,
  legacy: StoredSettings,
) {
  const { profiles, ...catalog } = normalizeSettings(current)
  const { profiles: imported, ...previous } = normalizeSettings(legacy)
  // Older desktop copies have no visibility decision. Inherit only a missing
  // field, keeping explicit lists (including []) subject to conflict checks.
  if (previous.hiddenLaunchOptions === undefined && catalog.hiddenLaunchOptions)
    previous.hiddenLaunchOptions = catalog.hiddenLaunchOptions
  const conflict = (
    existing: Record<string, unknown>,
    incoming: Record<string, unknown>,
  ) =>
    Object.entries(incoming).some(
      ([key, value]) =>
        Object.prototype.hasOwnProperty.call(existing, key) &&
        !isEqual(existing[key], value),
    )
  const extras = ({
    profiles,
    launchOptions,
    environmentVariableMerges,
    envVariableMerges,
    ...rest
  }: StoredSettings) => rest
  if (
    !isEqual(catalog, previous) ||
    conflict(profiles, imported) ||
    conflict(extras(current), extras(legacy))
  )
    return
  return {
    ...legacy,
    ...current,
    ...catalog,
    profiles: { ...imported, ...profiles },
  }
}

// Opaque IDs may be identical across the two namespaces. Keep these keys
// in sync with run.py. Reimporting definitions never rewrites this list.
export function launchOptionKey(item: Pick<LaunchOption, "id" | "valueId">) {
  return item.valueId ? "value:" + item.valueId : "option:" + item.id
}

export function isHidden(settings: Settings, item: LaunchOption) {
  return !!settings.hiddenLaunchOptions?.includes(launchOptionKey(item))
}

export function visibleLaunchOptions(settings: Settings) {
  if (!settings.hiddenLaunchOptions?.length) return settings.launchOptions
  const hidden = new Set(settings.hiddenLaunchOptions)
  return settings.launchOptions.filter(
    (item) => !hidden.has(launchOptionKey(item)),
  )
}

// A row represents either a single toggle or the entire dropdown. Resolve
// against the full library, including values displayed on another tab.
export function launchOptionTargets(options: LaunchOption[], id: string) {
  const option = options.find((item) => item.id === id)
  if (!option) return []
  return option.valueId
    ? options.filter((item) => item.valueId === option.valueId)
    : [option]
}

/**
 * Clear per-app profile state for the given launch option IDs across all profiles.
 * This ensures that when a launch option (or valueId group) is promoted to global,
 * no stale per-app state overrides the global default.
 */
export function clearProfileState(
  draft: WritableDraft<Settings>,
  ids: string[],
) {
  for (const profile of Object.values(draft.profiles)) {
    for (const id of ids) {
      if (ownValue(profile.state, id) !== undefined) delete profile.state[id]
    }
  }
}

export function canBeFallback(item: LaunchOption) {
  return !!item.valueId && !item.requireExplicitSelection
}

export function normalizeFallbackValues(draft: WritableDraft<Settings>) {
  const groups = new Map<string, LaunchOption[]>()
  draft.launchOptions.forEach((item) => {
    if (!canBeFallback(item)) {
      item.fallbackValue = false
      return
    }
    const siblings = groups.get(item.valueId) || []
    siblings.push(item)
    groups.set(item.valueId, siblings)
  })

  groups.forEach((siblings) => {
    let hasFallbackValue = false
    siblings.forEach((item) => {
      if (!item.fallbackValue) return
      if (hasFallbackValue) {
        item.fallbackValue = false
        return
      }
      hasFallbackValue = true
    })
  })
}

export function getCopyLabel(label: string, existingLabels: Iterable<string>) {
  const baseLabel = label || "Unnamed"
  const labels = new Set(existingLabels)
  let nextLabel = `${baseLabel} (Copy)`
  let index = 2

  while (labels.has(nextLabel)) {
    nextLabel = `${baseLabel} (Copy ${index})`
    index++
  }

  return nextLabel
}

export function getCopyValueId(
  valueId: string,
  existingValueIds: Iterable<string>,
) {
  const baseValueId =
    valueId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "unnamed"
  const valueIds = new Set(existingValueIds)
  let nextValueId = ""

  do {
    const suffix = uuid().replace(/-/g, "").slice(0, 4)
    nextValueId = `${baseValueId}-copy-${suffix}`
  } while (valueIds.has(nextValueId))

  return nextValueId
}

export function getSelectedValueIdLaunchOptionId(
  settings: Settings,
  appid: string,
  valueId: string,
): string | null {
  if (settings.hiddenLaunchOptions?.includes("value:" + valueId)) return null
  return underlyingDropdownChoice(settings, appid, valueId)
}

// Import reconciliation needs the choice that Unhide would restore, even
// though the dropdown currently contributes no selection or command.
export function underlyingDropdownChoice(
  settings: Settings,
  appid: string,
  valueId: string,
): string | null {
  const siblings = settings.launchOptions.filter(
    (item) => item.valueId === valueId,
  )
  return selectedChoice(siblings, ownValue(settings.profiles, appid))
}

function selectedChoice(siblings: LaunchOption[], appProfile?: Profile) {
  if (siblings.length === 0) return null

  // Explicit user choice wins.
  const explicitlyEnabled = siblings.find(
    (item) => ownValue(appProfile?.state, item.id) === true,
  )
  if (explicitlyEnabled) return explicitlyEnabled.id

  // Any explicit state on this group without a true means user selected Disabled.
  const hasExplicitState = siblings.some(
    (item) => ownValue(appProfile?.state, item.id) !== undefined,
  )
  if (hasExplicitState) return null

  // Global fallback for valueId groups: the globally-enabled option, if any.
  const globallyEnabled = siblings.find((item) => item.enableGlobally)
  if (globallyEnabled) return globallyEnabled.id

  // Preset imports must stay inert until explicitly selected; ordinary controls
  // retain their existing fallback/first-sibling behavior.
  const implicit = siblings.filter(canBeFallback)
  const fallback = implicit.find((item) => item.fallbackValue)
  return fallback?.id || implicit[0]?.id || null
}

export function getLaunchOptionState(
  settings: Settings,
  appid: string,
  launchOptionId: string,
): boolean {
  const launchOption = settings.launchOptions.find(
    (item) => item.id === launchOptionId,
  )
  if (!launchOption || isHidden(settings, launchOption)) return false

  if (launchOption.valueId) {
    return (
      getSelectedValueIdLaunchOptionId(
        settings,
        appid,
        launchOption.valueId,
      ) === launchOptionId
    )
  }

  return toggleState(launchOption, ownValue(settings.profiles, appid))
}

function toggleState(option: LaunchOption, profile?: Profile) {
  return ownValue(profile?.state, option.id) ?? !!option.enableGlobally
}

// Resolve a whole catalog without scanning it again for each ID and choice.
export function getEnabledLaunchOptionIds(
  options: LaunchOption[],
  profile?: Profile,
) {
  const enabled = new Set<string>()
  const choices = new Map<string, LaunchOption[]>()
  for (const option of options) {
    if (option.valueId) {
      const siblings = choices.get(option.valueId) ?? []
      siblings.push(option)
      choices.set(option.valueId, siblings)
    } else if (toggleState(option, profile)) {
      enabled.add(option.id)
    }
  }
  for (const siblings of choices.values()) {
    const selected = selectedChoice(siblings, profile)
    if (selected !== null) enabled.add(selected)
  }
  return enabled
}
