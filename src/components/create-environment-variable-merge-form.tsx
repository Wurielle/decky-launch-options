import { DialogButton } from "@decky/ui"
import { useMachine } from "@zag-js/react"
import {
  connectEnvVarMergeEditor,
  envVarMergeEditorMachine,
} from "../core/machines"
import type { EnvironmentVariableMerge } from "../core/shared"
import { usePlugin } from "./plugin-provider"
import { EnvironmentVariableMergeFields } from "./environment-variable-merge-fields"

export function CreateEnvironmentVariableMergeForm({
  defaultValue,
  onSubmit,
}: {
  defaultValue?: Partial<EnvironmentVariableMerge>
  onSubmit?: (values: EnvironmentVariableMerge) => void
}) {
  const { settings, onNotify } = usePlugin()
  const api = connectEnvVarMergeEditor(
    useMachine(envVarMergeEditorMachine, {
      settings,
      onNotify,
      mode: "create",
      defaultValue,
      onSubmit,
    }),
  )
  if (!api.data) return null

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "22px" }}>
      <EnvironmentVariableMergeFields data={api.data} onChange={api.setField} />
      <DialogButton
        style={{ flex: 1 }}
        disabled={!api.canSubmit}
        onClick={api.submit}
      >
        Add environment variable merge
      </DialogButton>
    </div>
  )
}
