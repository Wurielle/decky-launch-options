import type { WritableDraft } from "immer"
import type { Settings } from "../shared.ts"

export type SetSettings = (
  draftSettings: (draft: WritableDraft<Settings>) => void,
) => void
