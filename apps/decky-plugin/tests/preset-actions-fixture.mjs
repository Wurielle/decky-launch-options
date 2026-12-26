import { produce } from "immer"
import { sourceModule } from "./source-module.mjs"

const { createPresetActions } = await import(
  await sourceModule("src/teams/app-presets/actions.ts")
)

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
