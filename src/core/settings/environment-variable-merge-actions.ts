import { set } from "es-toolkit/compat"
import {
  type EnvironmentVariableMerge,
  environmentVariableMergeFactory,
} from "../shared.ts"
import type { SetSettings } from "./types.ts"

export function createEnvironmentVariableMergeActions(
  setSettings: SetSettings,
) {
  return {
    createEnvironmentVariableMerge: (
      environmentVariableMerge: EnvironmentVariableMerge,
    ) => {
      setSettings((draft) => {
        const merge = environmentVariableMergeFactory(environmentVariableMerge)
        if (draft.environmentVariableMerges.some(({ id }) => id === merge.id))
          throw new Error("Environment variable merge already exists")
        draft.environmentVariableMerges.unshift(merge)
      })
    },
    updateEnvironmentVariableMerge: (
      environmentVariableMerge: EnvironmentVariableMerge,
      path: keyof EnvironmentVariableMerge,
      value: EnvironmentVariableMerge[keyof EnvironmentVariableMerge],
    ) => {
      setSettings((draft) => {
        const index = draft.environmentVariableMerges.findIndex(
          (item) => item.id === environmentVariableMerge.id,
        )
        if (index === -1) return
        set(draft, ["environmentVariableMerges", index, path], value)
      })
    },
    deleteEnvironmentVariableMerge: (id: EnvironmentVariableMerge["id"]) => {
      setSettings((draft) => {
        const index = draft.environmentVariableMerges.findIndex(
          (item) => item.id === id,
        )
        if (index !== -1) draft.environmentVariableMerges.splice(index, 1)
      })
    },
  }
}
