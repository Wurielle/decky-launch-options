import { original } from "immer"
import type { StoreAdapter } from "../../core/adapters"
import { createLaunchOptionActions } from "../../core/settings/launch-option-actions"
import type { EnvironmentVariableMerge, LaunchOption } from "../../core/shared"
import {
  applyPreset,
  getGlobalPreference,
  resolvePreset,
  reviewPresetRecipe,
} from "./model"
import type { AppPreset } from "./model"
import type { SettingsService } from "../../core/settings-service"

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
        const localOptions = options
          .filter(
            (option) =>
              !protectedIds.has(option.id) &&
              !getGlobalPreference(current, option),
          )
          .map((option) => {
            const existing = current.launchOptions.find(
              (item) => item.id === option.id,
            )
            // Reusing a stable ID keeps its old list position. A value joining
            // an existing dropdown could otherwise become its first default
            // even without a fallback flag. Evaluate against the pre-batch list.
            const joinsDropdown =
              !!option.valueId &&
              option.valueId !== existing?.valueId &&
              current.launchOptions.some(
                (item) => item.valueId === option.valueId,
              )
            return {
              ...option,
              enableGlobally: existing?.enableGlobally ?? false,
              requireExplicitSelection:
                existing && !joinsDropdown
                  ? existing.requireExplicitSelection
                  : true,
              fallbackValue: joinsDropdown
                ? false
                : (existing?.fallbackValue ?? option.fallbackValue),
            }
          })
        createLaunchOptionActions((mutate) => {
          mutate(draft)
        }).batchCreateLaunchOptions(localOptions, merges)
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
