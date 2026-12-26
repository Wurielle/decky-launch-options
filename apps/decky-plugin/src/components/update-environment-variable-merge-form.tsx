import { DialogButton } from "@decky/ui"
import { useMachine } from "@zag-js/react"
import {
  connectEnvVarMergeEditor,
  envVarMergeEditorMachine,
} from "launch-options-core/machines"
import { useConfirmation, usePlugin } from "./plugin-provider"
import { EnvironmentVariableMergeFields } from "./environment-variable-merge-fields"

export function UpdateEnvironmentVariableMergeForm({
  id,
  onDelete,
}: {
  id: string
  onDelete?: () => void
}) {
  const { settings, onNotify } = usePlugin()
  const api = connectEnvVarMergeEditor(
    useMachine(envVarMergeEditorMachine, {
      settings,
      onNotify,
      mode: "edit",
      id,
      onDelete,
    }),
  )
  useConfirmation(
    api,
    api.pendingConfirmation
      ? {
          title: "Remove environment variable merge",
          description: `Do you want to remove the "${api.pendingConfirmation.name}" environment variable merge?`,
          okText: "Confirm",
          cancelText: "Cancel",
        }
      : null,
  )

  if (!api.data) return null

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "22px" }}>
      <EnvironmentVariableMergeFields data={api.data} onChange={api.setField} />
      <DialogButton
        style={{ flex: 1 }}
        disabled={!api.canDelete}
        onClick={api.requestDelete}
      >
        <div
          style={{
            color: "oklch(63.7% 0.237 25.331)",
            fontWeight: "bold",
          }}
        >
          Remove environment variable merge
        </div>
      </DialogButton>
    </div>
  )
}
