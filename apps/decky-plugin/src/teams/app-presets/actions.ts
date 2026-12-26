import { original } from "immer"
import type { StoreAdapter } from "launch-options-core/adapters"
import { createLaunchOptionActions } from "launch-options-core/settings/launch-option-actions"
import type {
  EnvironmentVariableMerge,
  LaunchOption,
  Settings,
} from "launch-options-core/shared"
import {
  canBeFallback,
  normalizeFallbackValues,
  ownValue,
} from "launch-options-core/utils/settings"
import {
  applyPreset,
  getGlobalPreference,
  resolvePreset,
  reviewPresetRecipe,
} from "./model"
import type { AppPreset } from "./model"
import type { SettingsService } from "launch-options-core/settings-service"

// The shared batch can see a mix of old and new siblings as it processes
// rows. Only the final membership distinguishes a rename from a real join.
function restoreRenamedDefaults(
  draft: Settings,
  previous: Map<string, LaunchOption>,
) {
  const retained = new Set<string>()
  const moved = []
  const converted = []
  for (const item of draft.launchOptions) {
    const existing = previous.get(item.id)
    if (!existing || !item.valueId) continue
    if (existing.valueId === item.valueId) retained.add(item.valueId)
    else if (!existing.valueId) converted.push(item)
    else if (canBeFallback(existing)) moved.push({ item, existing })
  }

  const renamed = new Set<string>()
  for (const { item, existing } of moved) {
    if (retained.has(item.valueId)) continue
    delete item.requireExplicitSelection
    item.fallbackValue = existing.fallbackValue
    renamed.add(item.valueId)
  }
  if (!renamed.size) return
  normalizeFallbackValues(draft)

  // The shared batch reconciles toggle Off against retained dropdowns.
  // A dropdown arriving under a new name needs the same protection.
  for (const item of converted) {
    if (!renamed.has(item.valueId)) continue
    for (const profile of Object.values(draft.profiles))
      if (ownValue(profile.state, item.id) === false)
        delete profile.state[item.id]
  }
}

// Re-evaluate global protection and selections against the replayed draft when
// the shared settings queue rolls back an earlier optimistic edit.
export function createPresetActions(
  update: SettingsService["update"],
  store: Pick<StoreAdapter, "toProfileKey">,
) {
  return {
    savePresetRecipe: async (
      options: LaunchOption[],
      merges: EnvironmentVariableMerge[],
      validateReview?: ReturnType<typeof reviewPresetRecipe>,
    ) => {
      await update((draft) => {
        const current = original(draft)!
        // Even a direct save without a dialog must not start writing an
        // initially protected option when the settings queue replays it.
        validateReview ??= reviewPresetRecipe(
          options.filter((item) => getGlobalPreference(current, item)),
          current,
        )
        const protectedIds = validateReview(current)
        const previous = new Map(
          current.launchOptions.map((item) => [item.id, item]),
        )
        const localOptions = options
          .filter(
            (option) =>
              !protectedIds.has(option.id) &&
              !getGlobalPreference(current, option),
          )
          .map((option) => {
            const existing = previous.get(option.id)
            // A stable ID retains its list position. Keep new values and
            // converted toggles out of the implicit first-sibling selection.
            const movesIntoDropdown =
              !!option.valueId && option.valueId !== existing?.valueId
            return {
              ...option,
              enableGlobally: existing?.enableGlobally ?? false,
              requireExplicitSelection:
                existing && !movesIntoDropdown
                  ? existing.requireExplicitSelection
                  : true,
              fallbackValue: existing?.fallbackValue ?? false,
            }
          })
        createLaunchOptionActions((mutate) => {
          mutate(draft)
        }).batchCreateLaunchOptions(localOptions, merges)
        restoreRenamedDefaults(draft, previous)
        // Batch normalization must not repair or otherwise edit a protected
        // user's control while importing an unrelated part of the recipe.
        for (const existing of current.launchOptions) {
          if (!getGlobalPreference(current, existing)) continue
          const index = draft.launchOptions.findIndex(
            (item) => item.id === existing.id,
          )
          draft.launchOptions[index] = existing
        }
      })
    },
    applyAppPreset: async (
      preset: AppPreset,
      previews: LaunchOption[] = [],
      reviewed?: ReturnType<typeof resolvePreset>,
    ) => {
      let result!: ReturnType<typeof applyPreset>
      await update((draft) => {
        // A caller without a dialog approves the initial selection. Keep the
        // plain snapshot across replays, never a revoked Immer draft.
        reviewed ??= resolvePreset(preset, original(draft)!, previews)
        result = applyPreset(
          draft,
          preset,
          previews,
          store.toProfileKey(preset.appid),
          reviewed,
        )
      })
      return result
    },
  }
}
