import { v4 as uuid } from "uuid"
import { set } from "es-toolkit/compat"
import {
  type EnvironmentVariableMerge,
  environmentVariableMergeFactory,
  type LaunchOption,
  launchOptionFactory,
} from "../shared.ts"
import {
  clearProfileState,
  getCopyLabel,
  getCopyValueId,
  normalizeFallbackValues,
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
  const preservedGlobalIdByValueId = new Map(
    incoming
      .filter((item) => item.valueId && globalIds.has(item.id))
      .map((item) => [item.valueId, item.id]),
  )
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

export function createLaunchOptionActions(setSettings: SetSettings) {
  return {
    updateLaunchOptionsGroup: (group: string, nextGroup: string) => {
      setSettings((draft) => {
        draft.launchOptions.forEach((item) => {
          if (item.group === group) item.group = nextGroup
        })
      })
    },
    swapLaunchOptions: (id: string, targetId: string) => {
      setSettings((draft) => {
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
    createLaunchOption: (launchOption: LaunchOption) => {
      setSettings((draft) => {
        const nextLaunchOption = launchOptionFactory(launchOption)
        // A failed optimistic deletion can restore the ID before replay.
        if (draft.launchOptions.some(({ id }) => id === nextLaunchOption.id))
          throw new Error("Launch option already exists")
        draft.launchOptions.unshift(nextLaunchOption)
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
    ) => {
      const commonFields = ["name", "group", "valueId", "priority"]
      setSettings((draft) => {
        const index = draft.launchOptions.findIndex(
          (item) => item.id === launchOption.id,
        )
        if (index === -1) return
        const syncLaunchOptionIdSet = syncLaunchOptionIds
          ? new Set(syncLaunchOptionIds)
          : null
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
            // Prefer the fallbackValue option as the global default.
            // Fall back to the edited option only if no fallbackValue exists.
            const fallbackOption = siblings.find((item) => item.fallbackValue)
            const selectedId = fallbackOption?.id ?? launchOption.id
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
    deleteLaunchOption: (id: LaunchOption["id"], expectedValueId?: string) => {
      setSettings((draft) => {
        const index = draft.launchOptions.findIndex((item) => item.id === id)
        if (
          expectedValueId !== undefined &&
          draft.launchOptions[index]?.valueId !== expectedValueId
        )
          throw new Error(
            "The dropdown value changed. Review it before deleting.",
          )
        if (index !== -1) draft.launchOptions.splice(index, 1)
        normalizeFallbackValues(draft)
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
        draft.launchOptions = draft.launchOptions.filter(
          (item) => !idsToDelete.has(item.id),
        )
        Object.values(draft.profiles).forEach((profile) => {
          Object.keys(profile.state).forEach((id) => {
            if (idsToDelete.has(id)) {
              delete profile.state[id]
            }
          })
        })
        normalizeFallbackValues(draft)
      })
    },
    deleteLaunchOptionsByIds: (
      ids: string[],
      expected: { valueId: string } | { group: string },
    ) => {
      setSettings((draft) => {
        const idsToDelete = new Set(ids)
        if (idsToDelete.size === 0) return
        // A failed optimistic move can change membership before replay.
        // Reject the whole confirmation before removing options or profile state.
        if (
          draft.launchOptions.filter(
            (item) =>
              idsToDelete.has(item.id) &&
              ("group" in expected
                ? item.group === expected.group
                : item.valueId === expected.valueId),
          ).length !== idsToDelete.size
        )
          throw new Error(
            "group" in expected
              ? "The group changed. Review it before deleting."
              : "The dropdown changed. Review it before deleting.",
          )
        draft.launchOptions = draft.launchOptions.filter(
          (item) => !idsToDelete.has(item.id),
        )
        Object.values(draft.profiles).forEach((profile) => {
          Object.keys(profile.state).forEach((id) => {
            if (idsToDelete.has(id)) {
              delete profile.state[id]
            }
          })
        })
        normalizeFallbackValues(draft)
      })
    },
    duplicateLaunchOption: (id: LaunchOption["id"]) => {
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
        const launchOption = draft.launchOptions.find((item) => item.id === id)
        if (!launchOption) return

        if (!launchOption.valueId) {
          const name = getCopyLabel(
            launchOption.name,
            draft.launchOptions.map((item) => item.name),
          )
          draft.launchOptions.unshift(
            launchOptionFactory({
              ...launchOption,
              id: copyId(launchOption.id),
              name,
            }),
          )
          normalizeFallbackValues(draft)
          return
        }

        const siblings = draft.launchOptions.filter(
          (item) => item.valueId === launchOption.valueId,
        )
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
