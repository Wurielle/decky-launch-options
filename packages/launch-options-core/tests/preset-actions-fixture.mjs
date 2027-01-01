import { produce } from "immer"

const { createPresetActions } =
  await import("launch-options-core/app-presets/actions")

// Keep the fixtures' persistence spies while running the production draft recipes.
export function presetActions(getSettings, save) {
  return createPresetActions(
    async (recipe) => {
      const current = getSettings()
      const next = produce(current, recipe)
      if (next !== current) await save(next)
      return next
    },
    { toProfileKey: (id) => id },
  )
}
