import { v4 as uuid } from "uuid"
import { isEqual } from "es-toolkit"
import { set } from "es-toolkit/compat"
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
  launchOptionTargets,
  normalizeFallbackValues,
  ownValue,
} from "../utils/settings.ts"
import type { SetSettings } from "./types.ts"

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

function removeOptions(draft: Settings, ids: Set<string>) {
  if (!ids.size) return
  // Explicit Off belongs to the dropdown even though its marker lives on
  // one value. Carry it across partial deletion, never across full removal.
  const groups = new Map<string, LaunchOption[]>()
  for (const option of draft.launchOptions) {
    if (option.valueId && ids.has(option.id)) groups.set(option.valueId, [])
  }
  for (const option of draft.launchOptions)
    groups.get(option.valueId)?.push(option)
  for (const siblings of groups.values()) {
    const survivor = siblings.find((item) => !ids.has(item.id))
    if (!survivor) continue
    for (const profile of Object.values(draft.profiles)) {
      const explicit = siblings.filter(
        (item) => ownValue(profile.state, item.id) !== undefined,
      )
      if (
        explicit.length &&
        explicit.every(
          (item) => ids.has(item.id) && profile.state[item.id] === false,
        )
      )
        profile.state = { ...profile.state, [survivor.id]: false }
    }
  }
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
        // Keep the current global valueId choice during reimport. Apps without
        // explicit profile state inherit enableGlobally, so replacing it would
        // reset their visible selection.
        const { options: nextLaunchOptions, preservedGlobalIdByValueId } =
          resolveImportDefaults(
            draft.launchOptions,
            launchOptions.map(launchOptionFactory),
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
    ) => {
      const commonFields = ["name", "group", "valueId", "priority"]
      setSettings((draft) => {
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
        // A rename can merge dropdowns. Retain the destination's global
        // regardless of the ordering of the source and destination values.
        const destinationGlobal =
          path === "valueId" && value && value !== launchOption.valueId
            ? draft.launchOptions.find(
                (item) => item.valueId === value && item.enableGlobally,
              )
            : undefined
        set(draft, ["launchOptions", index, path], value)

        // Propagate common field changes to either a frozen caller-provided group
        // or all siblings sharing the same valueId.
        if (
          syncCommonFields &&
          (syncLaunchOptionIdSet || launchOption.valueId) &&
          commonFields.includes(path)
        ) {
          for (let i = 0; i < draft.launchOptions.length; i++) {
            if (
              i !== index &&
              (syncLaunchOptionIdSet
                ? syncLaunchOptionIdSet.has(draft.launchOptions[i].id)
                : draft.launchOptions[i].valueId === launchOption.valueId)
            ) {
              set(draft, ["launchOptions", i, path], value)
            }
          }
        }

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
        if (
          path === "enableGlobally" &&
          (syncLaunchOptionIdSet || launchOption.valueId)
        ) {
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
