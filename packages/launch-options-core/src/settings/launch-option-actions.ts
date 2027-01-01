import { v4 as uuid } from "uuid"
import { isEqual } from "es-toolkit"
import { set } from "es-toolkit/compat"
import { original, produce } from "immer"
import {
  type EnvironmentVariableMerge,
  environmentVariableMergeFactory,
  type LaunchOption,
  launchOptionFactory,
  type Settings,
} from "../shared.ts"
import {
  canBeFallback,
  clearProfileState,
  getCopyLabel,
  getCopyValueId,
  getSelectedValueIdLaunchOptionId,
  launchOptionTargets,
  normalizeFallbackValues,
  ownValue,
} from "../utils/settings.ts"
import type { SetSettings } from "./types.ts"

// A replay may undo unrelated writes. Only the two dropdowns, their order
// and their per-app choices can affect a move. A label edit is independent.
function sameMoveInputs(
  before: Settings,
  after: Settings,
  option: LaunchOption,
  destination: string,
) {
  const affected = (settings: Settings) =>
    settings.launchOptions.filter(
      (item) =>
        item.id === option.id ||
        (item.valueId &&
          (item.valueId === option.valueId || item.valueId === destination)),
    )
  const items = affected(before)
  const definitions = (options: LaunchOption[]) =>
    options.map(({ name: _name, ...definition }) => definition)
  if (!isEqual(definitions(items), definitions(affected(after)))) return false
  if (before.profiles === after.profiles) return true
  const keys = new Set([
    ...Object.keys(before.profiles),
    ...Object.keys(after.profiles),
  ])
  for (const key of keys) {
    const previous = ownValue(before.profiles, key)?.state
    const current = ownValue(after.profiles, key)?.state
    if (
      previous !== current &&
      items.some(({ id }) => ownValue(previous, id) !== ownValue(current, id))
    )
      return false
  }
  return true
}

// Each keystroke starts from the same pre-typing snapshot, even after a
// transient merge. A replay gets its own base, without the rejected writes.
export function createValueIdEdit(source: Settings, ids: string[]) {
  const steps = new WeakMap([
    [source.launchOptions, { profiles: source.profiles, base: source }],
  ])
  function baseFor(settings: Settings) {
    const step = steps.get(settings.launchOptions)
    if (!step) return settings
    const { base, profiles } = step
    if (profiles === settings.profiles) return base

    // Keep intervening profile writes, undoing only this edit's temporary
    // selection changes. Never undo a new choice on a participating value.
    const keys = new Set([
      ...Object.keys(profiles),
      ...Object.keys(settings.profiles),
    ])
    const rebased = produce(settings.profiles, (draft) => {
      for (const key of keys) {
        const before = ownValue(base.profiles, key)?.state
        const typed = ownValue(profiles, key)?.state
        const current = ownValue(settings.profiles, key)?.state
        const changed = (id: string) =>
          ownValue(typed, id) !== ownValue(current, id)
        if (typed !== current && ids.some(changed))
          throw new Error("The dropdown changed. Review it before editing.")
        if (before === typed) continue
        const state = new Map(Object.entries(current ?? {}))
        for (const id of new Set([
          ...Object.keys(before ?? {}),
          ...Object.keys(typed ?? {}),
        ])) {
          const value = ownValue(before, id)
          if (value === ownValue(typed, id)) continue
          if (changed(id))
            throw new Error("The dropdown changed. Review it before editing.")
          if (value === undefined) state.delete(id)
          else state.set(id, value)
        }
        draft[key].state = Object.fromEntries(state)
      }
    })
    return { ...base, profiles: rebased }
  }
  return {
    source,
    ids,
    includes: (settings: Settings) => steps.has(settings.launchOptions),
    apply(
      save: SetSettings,
      option: LaunchOption,
      destination: string,
    ): SetSettings {
      // A new keystroke after a rollback sees the rebased dropdowns. Only
      // compare replays to the inputs for this particular keystroke.
      let reviewed: Settings | undefined
      return (recipe) =>
        save((draft) => {
          const current = original(draft)!
          const base = baseFor(current)
          reviewed ??= base
          if (
            base !== reviewed &&
            !sameMoveInputs(reviewed, base, option, destination)
          )
            throw new Error("The dropdown changed. Review it before editing.")
          const next = produce(base, recipe)
          draft.launchOptions = next.launchOptions
          draft.profiles = next.profiles
          steps.set(next.launchOptions, { profiles: next.profiles, base })
        })
    },
  }
}

export function importCommandError(items: Partial<LaunchOption>[]) {
  if (
    items.some(
      ({ on, off }) =>
        (on !== undefined && typeof on !== "string") ||
        (off !== undefined && typeof off !== "string"),
    )
  )
    return "Launch option commands must be strings or omitted."
  return undefined
}

function validateRecipeIds(items: { id?: string }[], label: string) {
  const seen = new Set<string>()
  for (const { id } of items) {
    if (id === undefined) continue
    if (typeof id !== "string" || !id || seen.has(id))
      throw new Error(
        `${label} IDs must be unique non-empty strings or omitted.`,
      )
    seen.add(id)
  }
}

// Preview and persistence must agree about inherited global defaults.
export function resolveImportDefaults(
  existing: LaunchOption[],
  incoming: LaunchOption[],
) {
  const globalIds = new Set(
    existing.filter((item) => item.enableGlobally).map((item) => item.id),
  )
  const destinations = new Map(incoming.map((item) => [item.id, item.valueId]))
  const touched = new Set(destinations.values())
  const preservedGlobalIdByValueId = new Map<string, string>()
  function choose({ id, valueId }: LaunchOption) {
    if (valueId && !preservedGlobalIdByValueId.has(valueId))
      preservedGlobalIdByValueId.set(valueId, id)
  }
  // An omitted sibling still belongs to the dropdown. Prefer a retained
  // selection, then a global moving into the group, then a recipe default.
  for (const item of existing) {
    if (
      item.enableGlobally &&
      touched.has(item.valueId) &&
      (destinations.get(item.id) ?? item.valueId) === item.valueId
    )
      choose(item)
  }
  for (const item of incoming) if (globalIds.has(item.id)) choose(item)
  for (const item of incoming) if (item.enableGlobally) choose(item)
  const options = incoming.map((item) => {
    const preserved = preservedGlobalIdByValueId.get(item.valueId)
    const enableGlobally = preserved
      ? item.id === preserved
      : item.enableGlobally || globalIds.has(item.id)
    return enableGlobally === item.enableGlobally
      ? item
      : { ...item, enableGlobally }
  })
  return { options, preservedGlobalIdByValueId }
}

type Destination = Pick<LaunchOption, "valueId" | "enableGlobally">

// Explicit Off belongs to the dropdown even though its marker lives on
// one value. Reconcile against the old membership, including batch moves.
function preserveOff(
  draft: Settings,
  leaving: Set<string>,
  destinations?: Map<string, Destination>,
) {
  const selections: {
    key: string
    valueId: string
    selected: string
    id: string
  }[] = []
  const groups = new Map<string, LaunchOption[]>()
  const toggles: LaunchOption[][] = []
  const retained = new Set<string>()
  for (const option of draft.launchOptions) {
    // A standalone Off marker belongs to this toggle alone. Treat it as a
    // single departing value when it joins an existing dropdown.
    if (!option.valueId) {
      if (destinations?.get(option.id)?.valueId) toggles.push([option])
      continue
    }
    if (leaving.has(option.id)) groups.set(option.valueId, [])
    else retained.add(option.valueId)
  }
  for (const option of draft.launchOptions)
    groups.get(option.valueId)?.push(option)
  for (const siblings of [...groups.values(), ...toggles]) {
    const survivor = siblings.find((item) => !leaving.has(item.id))
    // Keep Off through a whole-group rename. A merge into an existing
    // dropdown must instead respect that destination's own selection.
    const departing = siblings.filter((item) => {
      if (!leaving.has(item.id)) return false
      const destination = destinations?.get(item.id)?.valueId
      return !!survivor || (!!destination && retained.has(destination))
    })
    // A detached global toggle now needs its own opt-out. The old marker
    // may live on a different sibling (for example after a reorder).
    const detached = siblings.filter((item) => {
      const next = destinations?.get(item.id)
      return next?.enableGlobally && !next.valueId
    })
    if (!departing.length && !detached.length) continue
    for (const [key, profile] of Object.entries(draft.profiles)) {
      if (!siblings.some((item) => ownValue(profile.state, item.id) === false))
        continue
      const selectedSibling = siblings.find(
        (item) => ownValue(profile.state, item.id) === true,
      )
      if (selectedSibling && leaving.has(selectedSibling.id)) continue
      if (!selectedSibling) {
        for (const item of detached)
          if (ownValue(profile.state, item.id) !== false)
            profile.state = { ...profile.state, [item.id]: false }
      }
      const moved = departing.filter((item) => {
        const next = destinations?.get(item.id)
        // A previous Quick select can leave a toggle's opt-out alongside
        // a selected sibling. It must not turn off the next dropdown.
        if (selectedSibling)
          return (
            item.enableGlobally &&
            ownValue(profile.state, item.id) === false &&
            !!next?.valueId &&
            retained.has(next.valueId)
          )
        // Moving the global directly must honor the same opt-out as
        // detaching it first, even when a sibling carries the marker.
        return (
          ownValue(profile.state, item.id) === false ||
          (next?.enableGlobally && retained.has(next.valueId))
        )
      })
      if (!moved.length) continue
      if (
        !selectedSibling &&
        survivor &&
        !siblings.some(
          (item) =>
            !leaving.has(item.id) && ownValue(profile.state, item.id) === false,
        )
      )
        profile.state = { ...profile.state, [survivor.id]: false }
      for (const item of moved) {
        if (detached.includes(item)) continue
        delete profile.state[item.id]
        const valueId = destinations?.get(item.id)?.valueId
        if (!valueId) continue
        const selected = getSelectedValueIdLaunchOptionId(draft, key, valueId)
        if (selected && !leaving.has(selected))
          selections.push({ key, valueId, selected, id: item.id })
      }
    }
  }
  // An incoming first sibling could silently replace an implicit selection.
  // Preserve it only for affected apps, without reordering other users' lists.
  return () => {
    for (const { key, valueId, selected, id } of selections) {
      const current = getSelectedValueIdLaunchOptionId(draft, key, valueId)
      const profile = draft.profiles[key]
      // Keep the opt-out if this global is detached again. The explicit
      // destination choice takes precedence while they share a dropdown.
      if (
        draft.launchOptions.some(
          (item) => item.id === id && item.enableGlobally,
        )
      )
        profile.state = { ...profile.state, [id]: false, [selected]: true }
      else if (
        current &&
        leaving.has(current) &&
        ownValue(profile.state, current) !== true
      )
        profile.state = { ...profile.state, [selected]: true }
    }
  }
}

function prepareMoves(draft: Settings, destinations: Map<string, Destination>) {
  const leaving = new Set<string>()
  for (const { id, valueId } of draft.launchOptions) {
    const destination = destinations.get(id)?.valueId
    if (destination !== undefined && destination !== valueId) leaving.add(id)
  }
  return leaving.size ? preserveOff(draft, leaving, destinations) : undefined
}

function removeOptions(draft: Settings, ids: Set<string>) {
  if (!ids.size) return
  preserveOff(draft, ids)
  draft.launchOptions = draft.launchOptions.filter((item) => !ids.has(item.id))
  clearProfileState(draft, [...ids])
  normalizeFallbackValues(draft)
}

export function createLaunchOptionActions(setSettings: SetSettings) {
  return {
    updateLaunchOptionsGroup: (
      group: string,
      nextGroup: string,
      reviewed?: LaunchOption[],
    ) => {
      setSettings((draft) => {
        const targets = draft.launchOptions.filter(
          (item) => item.group === group,
        )
        if (reviewed && !isEqual(targets, reviewed))
          throw new Error("The group changed. Review it before renaming.")
        targets.forEach((item) => {
          item.group = nextGroup
        })
      })
    },
    swapLaunchOptions: (
      id: string,
      targetId: string,
      reviewed: LaunchOption[],
    ) => {
      setSettings((draft) => {
        if (
          !reviewed.some((item) => item.id === targetId) ||
          !isEqual(launchOptionTargets(draft.launchOptions, id), reviewed)
        )
          throw new Error("The dropdown changed. Review it before reordering.")
        const index = draft.launchOptions.findIndex((item) => item.id === id)
        const targetIndex = draft.launchOptions.findIndex(
          (item) => item.id === targetId,
        )
        if (index === -1 || targetIndex === -1 || index === targetIndex) return

        const launchOption = draft.launchOptions[index]
        draft.launchOptions[index] = draft.launchOptions[targetIndex]
        draft.launchOptions[targetIndex] = launchOption
      })
    },
    createLaunchOption: (
      launchOption: LaunchOption,
      source?: { id: string; reviewed: LaunchOption[] },
      reviewedGlobal: LaunchOption[] = [],
    ) => {
      setSettings((draft) => {
        // A single dropdown copy can depend on an optimistic edit. Verify
        // the source and its group again when the creation is replayed.
        if (
          source &&
          !isEqual(
            launchOptionTargets(draft.launchOptions, source.id),
            source.reviewed,
          )
        )
          throw new Error("The dropdown changed. Review it before duplicating.")
        const nextLaunchOption = launchOptionFactory(launchOption)
        // A failed optimistic deletion can restore the ID before replay.
        if (draft.launchOptions.some(({ id }) => id === nextLaunchOption.id))
          throw new Error("Launch option already exists")
        if (nextLaunchOption.enableGlobally && nextLaunchOption.valueId) {
          const siblings = draft.launchOptions.filter(
            (item) => item.valueId === nextLaunchOption.valueId,
          )
          if (!isEqual(siblings, reviewedGlobal))
            throw new Error(
              "The dropdown changed. Review it before enabling globally.",
            )
          for (const item of siblings) item.enableGlobally = false
          clearProfileState(draft, [
            ...siblings.map((item) => item.id),
            nextLaunchOption.id,
          ])
        }
        // The first eligible sibling can follow any number of inert preset
        // values. A copy must not take its place as the implicit selection.
        if (
          source &&
          !source.reviewed.some(
            (item) =>
              item.enableGlobally ||
              (canBeFallback(item) && item.fallbackValue),
          )
        ) {
          const first = draft.launchOptions.findIndex(
            (item) =>
              item.valueId === nextLaunchOption.valueId && canBeFallback(item),
          )
          draft.launchOptions.splice(first + 1, 0, nextLaunchOption)
        } else draft.launchOptions.unshift(nextLaunchOption)
        normalizeFallbackValues(draft)
      })
    },
    batchCreateLaunchOptions: (
      launchOptions: LaunchOption[],
      environmentVariableMerges: EnvironmentVariableMerge[] = [],
    ) => {
      setSettings((draft) => {
        if (
          launchOptions.some(
            (item) =>
              item.group !== undefined && typeof item.group !== "string",
          )
        )
          throw new Error("Launch option group must be a string or omitted.")
        const commandError = importCommandError(launchOptions)
        if (commandError) throw new Error(commandError)
        validateRecipeIds(launchOptions, "Launch option")
        validateRecipeIds(
          environmentVariableMerges,
          "Environment variable merge",
        )
        // Keep the current global valueId choice during reimport. Apps without
        // explicit profile state inherit enableGlobally, so replacing it would
        // reset their visible selection.
        const { options: nextLaunchOptions, preservedGlobalIdByValueId } =
          resolveImportDefaults(
            draft.launchOptions,
            launchOptions.map(launchOptionFactory),
          )
        const restoreSelections = prepareMoves(
          draft,
          new Map(nextLaunchOptions.map((item) => [item.id, item])),
        )

        nextLaunchOptions.forEach((nextLaunchOption) => {
          const existingLaunchOptionIndex = draft.launchOptions.findIndex(
            (item) => item.id === nextLaunchOption.id,
          )
          // Catalog reimports must not reactivate previously inert preset
          // controls, including newly added choices in an inert dropdown.
          const existingSiblings = draft.launchOptions.filter(
            (item) =>
              nextLaunchOption.valueId &&
              item.valueId === nextLaunchOption.valueId,
          )
          if (
            draft.launchOptions[existingLaunchOptionIndex]
              ?.requireExplicitSelection ||
            (existingSiblings.length > 0 &&
              existingSiblings.every((item) => item.requireExplicitSelection))
          ) {
            nextLaunchOption.requireExplicitSelection = true
          }
          if (existingLaunchOptionIndex !== -1) {
            draft.launchOptions[existingLaunchOptionIndex] = nextLaunchOption
          } else {
            draft.launchOptions.unshift(nextLaunchOption)
          }
        })
        draft.launchOptions.forEach((item) => {
          const preservedGlobalId = preservedGlobalIdByValueId.get(item.valueId)
          if (preservedGlobalId) {
            item.enableGlobally = item.id === preservedGlobalId
          }
        })
        normalizeFallbackValues(draft)
        restoreSelections?.()
        // Save the recipe's controls and merge rules in the same settings write.
        environmentVariableMerges.forEach((merge) => {
          const nextMerge = environmentVariableMergeFactory(merge)
          const index = draft.environmentVariableMerges.findIndex(
            (item) => item.id === nextMerge.id,
          )
          if (index === -1) draft.environmentVariableMerges.unshift(nextMerge)
          else draft.environmentVariableMerges[index] = nextMerge
        })
      })
    },
    updateLaunchOption: (
      launchOption: LaunchOption,
      path: string,
      value: any,
      syncCommonFields = true,
      syncLaunchOptionIds?: string[],
      reviewed?: LaunchOption[],
      valueIdEdit?: ReturnType<typeof createValueIdEdit>,
    ) => {
      const commonFields = ["name", "group", "valueId", "priority"]
      const save =
        path === "valueId" && valueIdEdit
          ? valueIdEdit.apply(setSettings, launchOption, value)
          : setSettings
      save((draft) => {
        const index = draft.launchOptions.findIndex(
          (item) => item.id === launchOption.id,
        )
        const syncLaunchOptionIdSet = syncLaunchOptionIds
          ? new Set(syncLaunchOptionIds)
          : null
        if (
          reviewed &&
          !isEqual(
            launchOptionTargets(draft.launchOptions, launchOption.id),
            reviewed,
          )
        )
          throw new Error("The dropdown changed. Review it before editing.")
        if (
          path === "enableGlobally" &&
          reviewed &&
          syncLaunchOptionIdSet &&
          !isEqual(
            syncLaunchOptionIdSet,
            new Set(reviewed.map((item) => item.id)),
          )
        )
          throw new Error(
            "The dropdown changed. Reopen it before changing global settings.",
          )
        // A replay can restore a different Value ID for part of the frozen
        // selection. Validate the whole set before touching any profile.
        if (
          path === "enableGlobally" ||
          path === "fallbackValue" ||
          (syncCommonFields &&
            syncLaunchOptionIdSet &&
            commonFields.includes(path))
        ) {
          const ids = syncLaunchOptionIdSet ?? new Set([launchOption.id])
          if (
            index === -1 ||
            draft.launchOptions.filter(
              (item) =>
                ids.has(item.id) && item.valueId === launchOption.valueId,
            ).length !== ids.size
          )
            throw new Error("The dropdown changed. Review it before editing.")
        }
        if (index === -1) return
        if (
          path === "fallbackValue" &&
          !canBeFallback(draft.launchOptions[index])
        )
          return

        // Resolve common edits once so profile reconciliation and the field
        // change use the same frozen selection, even on a replay.
        const targets =
          syncCommonFields && commonFields.includes(path)
            ? draft.launchOptions.filter(
                (item) =>
                  item.id === launchOption.id ||
                  (syncLaunchOptionIdSet
                    ? syncLaunchOptionIdSet.has(item.id)
                    : !!launchOption.valueId &&
                      item.valueId === launchOption.valueId),
              )
            : [draft.launchOptions[index]]
        const restoreSelections =
          path === "valueId"
            ? prepareMoves(
                draft,
                new Map(
                  targets.map((item) => [
                    item.id,
                    { valueId: value, enableGlobally: item.enableGlobally },
                  ]),
                ),
              )
            : undefined
        // A rename can merge dropdowns. Retain the destination's global
        // regardless of the ordering of the source and destination values.
        const destinationGlobal =
          path === "valueId" && value && value !== launchOption.valueId
            ? draft.launchOptions.find(
                (item) => item.valueId === value && item.enableGlobally,
              )
            : undefined
        for (const item of targets) set(item, [path], value)

        if (destinationGlobal) {
          for (const item of draft.launchOptions)
            if (item.valueId === value && item.id !== destinationGlobal.id)
              item.enableGlobally = false
        }

        if (path === "fallbackValue") {
          const updatedLaunchOption = draft.launchOptions[index]
          if (!updatedLaunchOption.valueId || !value) {
            updatedLaunchOption.fallbackValue = false
          } else {
            draft.launchOptions.forEach((item) => {
              if (item.valueId === updatedLaunchOption.valueId) {
                item.fallbackValue = item.id === updatedLaunchOption.id
              }
            })
          }
        }

        // For valueId groups, global state is represented by exactly one sibling
        // having enableGlobally=true, or none (None).
        if (path === "enableGlobally" && launchOption.valueId) {
          const siblings = syncLaunchOptionIdSet
            ? draft.launchOptions.filter((item) =>
                syncLaunchOptionIdSet.has(item.id),
              )
            : draft.launchOptions.filter(
                (item) => item.valueId === launchOption.valueId,
              )
          const siblingIds = siblings.map((item) => item.id)

          if (value) {
            // A frozen editor must not silently replace another group's global.
            if (
              syncLaunchOptionIdSet &&
              launchOption.valueId &&
              draft.launchOptions.some(
                (item) =>
                  item.valueId === launchOption.valueId &&
                  !syncLaunchOptionIdSet.has(item.id) &&
                  item.enableGlobally,
              )
            )
              throw new Error(
                "The dropdown changed. Reopen it before enabling globally.",
              )
            // Only a whole-dropdown switch delegates the choice to the fallback.
            const selectedId = syncCommonFields
              ? (siblings.find(
                  (item) => canBeFallback(item) && item.fallbackValue,
                )?.id ?? launchOption.id)
              : launchOption.id
            siblings.forEach((item) => {
              item.enableGlobally = item.id === selectedId
            })
          } else {
            siblings.forEach((item) => {
              item.enableGlobally = false
            })
          }

          clearProfileState(draft, siblingIds)
        }

        // For non-valueId options, clear per-app state whenever enableGlobally changes
        if (path === "enableGlobally" && !launchOption.valueId) {
          clearProfileState(draft, [launchOption.id])
        }

        normalizeFallbackValues(draft)
        restoreSelections?.()
      })
    },
    deleteLaunchOption: (
      id: LaunchOption["id"],
      expectedValueId?: string,
      reviewed?: LaunchOption,
    ) => {
      setSettings((draft) => {
        const index = draft.launchOptions.findIndex((item) => item.id === id)
        if (
          (expectedValueId !== undefined &&
            draft.launchOptions[index]?.valueId !== expectedValueId) ||
          (reviewed && !isEqual(draft.launchOptions[index], reviewed))
        )
          throw new Error(
            "The dropdown value changed. Review it before deleting.",
          )
        if (index !== -1) removeOptions(draft, new Set([id]))
      })
    },
    deleteLaunchOptionsByValueId: (valueId: string) => {
      setSettings((draft) => {
        const idsToDelete = new Set(
          draft.launchOptions
            .filter((item) => item.valueId === valueId)
            .map((item) => item.id),
        )
        if (idsToDelete.size === 0) return
        removeOptions(draft, idsToDelete)
      })
    },
    deleteLaunchOptionsByIds: (
      ids: string[],
      expected: { valueId: string } | { group: string },
      reviewed?: LaunchOption[],
    ) => {
      setSettings((draft) => {
        const idsToDelete = new Set(ids)
        if (idsToDelete.size === 0) return
        // A failed optimistic move can change membership before replay.
        // Reject the whole confirmation before removing options or profile state.
        const targets = draft.launchOptions.filter((item) =>
          idsToDelete.has(item.id),
        )
        if (
          targets.length !== idsToDelete.size ||
          targets.some((item) =>
            "group" in expected
              ? item.group !== expected.group
              : item.valueId !== expected.valueId,
          ) ||
          (reviewed && !isEqual(targets, reviewed))
        )
          throw new Error(
            "group" in expected
              ? "The group changed. Review it before deleting."
              : "The dropdown changed. Review it before deleting.",
          )
        removeOptions(draft, idsToDelete)
      })
    },
    duplicateLaunchOption: (
      id: LaunchOption["id"],
      reviewed?: LaunchOption[],
    ) => {
      // Later edits may already refer to the optimistic copies when this
      // recipe is replayed. Keep identities per source, independent of order.
      const copies = new Map<string, string>()
      const copyId = (source: string) => {
        const existing = copies.get(source)
        if (existing) return existing
        const generated = uuid()
        copies.set(source, generated)
        return generated
      }
      let valueId: string | undefined
      setSettings((draft) => {
        const siblings = launchOptionTargets(draft.launchOptions, id)
        if (reviewed && !isEqual(siblings, reviewed))
          throw new Error("The dropdown changed. Review it before duplicating.")
        const launchOption = siblings.find((item) => item.id === id)
        if (!launchOption) return
        // Keep plain snapshots, never revoked Immer drafts, for replay.
        reviewed ??= siblings.map((item) => ({ ...item }))

        if (!launchOption.valueId) {
          const name = getCopyLabel(
            launchOption.name,
            draft.launchOptions.map((item) => item.name),
          )
          draft.launchOptions.unshift(
            launchOptionFactory({
              ...launchOption,
              id: copyId(launchOption.id),
              source: undefined,
              name,
            }),
          )
          normalizeFallbackValues(draft)
          return
        }

        valueId ??= getCopyValueId(
          launchOption.valueId,
          draft.launchOptions.map((item) => item.valueId).filter(Boolean),
        )
        const namesByOriginalName = new Map<string, string>()

        ;[...siblings].reverse().forEach((sibling) => {
          if (!namesByOriginalName.has(sibling.name)) {
            namesByOriginalName.set(
              sibling.name,
              getCopyLabel(
                sibling.name,
                draft.launchOptions.map((item) => item.name),
              ),
            )
          }

          draft.launchOptions.unshift(
            launchOptionFactory({
              ...sibling,
              id: copyId(sibling.id),
              source: undefined,
              name: namesByOriginalName.get(sibling.name) || sibling.name,
              valueId,
            }),
          )
        })

        normalizeFallbackValues(draft)
      })
    },
  }
}
