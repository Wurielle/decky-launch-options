import { DialogButton } from "@decky/ui"
import { useMachine } from "@zag-js/react"
import {
  connectLaunchOptionEditor,
  launchOptionEditorMachine,
} from "launch-options-core/machines"
import type { LaunchOption } from "launch-options-core/shared"
import { LaunchOptionFields } from "./launch-option-fields"
import { usePlugin } from "./plugin-provider"

interface CreateLaunchOptionFormProps {
  defaultValue?: Partial<LaunchOption>
  onSubmit?: (values: LaunchOption) => void
}

export function useCreateLaunchOption({
  defaultValue,
  onSubmit,
}: CreateLaunchOptionFormProps = {}) {
  const { settings, onNotify } = usePlugin()
  const service = useMachine(launchOptionEditorMachine, {
    settings,
    mode: "create",
    defaultValue,
    onSubmit,
    onNotify,
  })
  return connectLaunchOptionEditor(service)
}

export function CreateLaunchOptionForm(props: CreateLaunchOptionFormProps) {
  const api = useCreateLaunchOption(props)
  return <CreateLaunchOptionContent api={api} />
}

export function CreateLaunchOptionContent({
  api,
}: {
  api: ReturnType<typeof connectLaunchOptionEditor>
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "22px" }}>
      <LaunchOptionFields api={api} />
      <DialogButton
        style={{ flex: 1 }}
        disabled={!api.canSubmit}
        onClick={api.submit}
      >
        Add launch option
      </DialogButton>
    </div>
  )
}
