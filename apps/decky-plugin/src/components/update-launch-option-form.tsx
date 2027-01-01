import type { PluginServices } from "../stores"
import { DialogButton, showModal } from "@decky/ui"
import { useMachine } from "@zag-js/react"
import {
  connectLaunchOptionEditor,
  launchOptionEditorMachine,
} from "launch-options-core/machines"
import { ModalWrapper } from "../teams/launch-options/components/modal-wrapper"
import { DropdownValueList } from "./dropdown-value-list"
import { deleteLabel, LaunchOptionFields } from "./launch-option-fields"
import { usePlugin } from "./plugin-provider"

function showIndividualLaunchOptionModal(
  services: PluginServices,
  id: string,
  onDelete: () => void,
) {
  const modal = showModal(
    <ModalWrapper
      services={services}
      title="Edit dropdown value"
      onClose={() => modal.Close()}
    >
      <UpdateLaunchOptionForm
        id={id}
        onDelete={() => {
          modal.Close()
          onDelete()
        }}
        commonOnly={false}
        syncCommonFields={false}
      />
    </ModalWrapper>,
  )
}

interface UpdateLaunchOptionFormProps {
  id: string
  onDelete?: () => void
  onUpdate?: () => void
  commonOnly?: boolean
  syncCommonFields?: boolean
  deleteByValueId?: boolean
}

export function UpdateLaunchOptionForm(props: UpdateLaunchOptionFormProps) {
  return <Editor key={props.id} {...props} />
}

function Editor({
  id,
  onDelete,
  onUpdate,
  commonOnly = true,
  syncCommonFields = true,
  deleteByValueId = false,
}: UpdateLaunchOptionFormProps) {
  const { settings, onNotify, services } = usePlugin()
  const service = useMachine(launchOptionEditorMachine, {
    settings,
    mode: "edit",
    launchOptionId: id,
    commonOnly,
    syncCommonFields,
    deleteByValueId,
    onDelete,
    onUpdate,
    onNotify,
  })
  const api = connectLaunchOptionEditor(service)
  if (!api.data) return <div>This launch option is no longer available.</div>

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "22px" }}>
      <LaunchOptionFields api={api} />
      {api.hidePerValue && (
        <DropdownValueList
          api={api}
          onEdit={(id) =>
            showIndividualLaunchOptionModal(services, id, api.valueDeleted)
          }
        />
      )}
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
          {deleteLabel(api.deleteGroup)}
        </div>
      </DialogButton>
    </div>
  )
}
