import { DialogButton } from "@decky/ui"
import { useMachine } from "@zag-js/react"
import {
  connectEnvVarMergeEditor,
  envVarMergeEditorMachine,
} from "launch-options-core/machines"
import type { EnvironmentVariableMerge } from "launch-options-core/shared"
import { usePlugin } from "./plugin-provider"
import { EnvironmentVariableMergeFields } from "./environment-variable-merge-fields"

interface CreateEnvironmentVariableMergeFormProps {
  defaultValue?: Partial<EnvironmentVariableMerge>
  onSubmit?: (values: EnvironmentVariableMerge) => void
}

export function useCreateEnvironmentVariableMerge({
  defaultValue,
  onSubmit,
}: CreateEnvironmentVariableMergeFormProps = {}) {
  const { settings, onNotify } = usePlugin()
  return connectEnvVarMergeEditor(
    useMachine(envVarMergeEditorMachine, {
      settings,
      onNotify,
      mode: "create",
      defaultValue,
      onSubmit,
    }),
  )
}

export function CreateEnvironmentVariableMergeForm(
  props: CreateEnvironmentVariableMergeFormProps,
) {
  const api = useCreateEnvironmentVariableMerge(props)
  return <CreateEnvironmentVariableMergeContent api={api} />
}

export function CreateEnvironmentVariableMergeContent({
  api,
}: {
  api: ReturnType<typeof connectEnvVarMergeEditor>
}) {
  if (!api.data) return null

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "22px" }}>
      <EnvironmentVariableMergeFields
        data={api.data}
        onChange={api.setField}
        disabled={api.submitting}
      />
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
