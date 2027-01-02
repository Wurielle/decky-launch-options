import {
  applyPreset,
  bindPresetToApp,
  getGlobalPreference,
  isPresetSelected,
  parsePreset,
  parsePresetDefinition,
  prepareRecipeImport as prepareImport,
  resolvePreset,
  reviewPresetRecipe,
  storeKey,
} from "launch-options-core/app-presets/model"
import type { Recipe, Settings } from "launch-options-core/shared"
import { supportsDecky } from "../recipe-store/recipes"
import type { SavedStore } from "../recipe-store/store"

export type {
  AppPreset,
  PresetDefinition,
  PresetReference,
  PresetSkip,
} from "launch-options-core/app-presets/model"
export {
  applyPreset,
  bindPresetToApp,
  getGlobalPreference,
  isPresetSelected,
  parsePreset,
  parsePresetDefinition,
  resolvePreset,
  reviewPresetRecipe,
  storeKey,
}

export function prepareRecipeImport(
  recipe: Recipe,
  store: SavedStore,
  preserveGlobals?: Settings,
): Recipe {
  if (!supportsDecky(recipe)) throw new Error("Recipe unavailable.")
  return prepareImport(recipe, store, preserveGlobals)
}
