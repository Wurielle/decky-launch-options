import { DialogButton } from "@decky/ui"
import { useMachine } from "@zag-js/react"
import {
  connectLaunchOptionEditor,
  launchOptionEditorMachine,
} from "../core/machines"
import type { LaunchOption } from "../core/shared"
import { LaunchOptionFields } from "./launch-option-fields"
import { usePlugin } from "./plugin-provider"

export function CreateLaunchOptionForm({
  defaultValue,
  onSubmit,
}: {
  defaultValue?: Partial<LaunchOption>
  onSubmit?: (values: LaunchOption) => void
}) {
  const { settings, onNotify } = usePlugin()
  const service = useMachine(launchOptionEditorMachine, {
    settings,
    mode: "create",
    defaultValue,
    onSubmit,
    onNotify,
  })
  const api = connectLaunchOptionEditor(service)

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
