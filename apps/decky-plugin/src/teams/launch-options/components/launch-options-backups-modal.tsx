import { DialogButton, Field, Focusable } from "@decky/ui"
import { useMachine } from "@zag-js/react"
import {
  ActionMenuButton,
  type MenuAction,
} from "../../../components/action-menu-button"
import { useConfirmation, usePlugin } from "../../../components/plugin-provider"
import { backupsMachine, connectBackups } from "launch-options-core/machines"
import { formatBackupDate } from "launch-options-core/machines/backups"

interface LaunchOptionsBackupsModalProps {
  profileKey: string
  onRestored: () => void
}

export function LaunchOptionsBackupsModal({
  profileKey,
  onRestored,
}: LaunchOptionsBackupsModalProps) {
  const { settings, platform, store, onNotify } = usePlugin()
  const service = useMachine(backupsMachine, {
    capabilities: store.capabilities,
    settings,
    platform,
    profileKey,
    inlineLoadError: true,
    onNotify,
    onRestored,
  })
  const api = connectBackups(service)
  useConfirmation(api, api.pendingConfirmation)

  if (api.state === "loading") {
    return <div>Loading backups...</div>
  }

  if (api.state === "restoring") {
    return <div role="status">Restoring backup...</div>
  }

  if (api.loadError) {
    return (
      <Focusable style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div role="alert">{api.loadError}</div>
        <DialogButton onClick={api.reload}>Reload</DialogButton>
      </Focusable>
    )
  }

  if (!api.backups.length) {
    return <div>No original launch options backups found for this app.</div>
  }

  function backupActions(id: string) {
    const actions: MenuAction[] = []
    if (store.capabilities.originalLaunchOptions) {
      actions.push({ label: "Restore", onSelected: () => api.restore(id) })
    }
    if (store.capabilities.copyCommand && platform.copyToClipboard) {
      actions.push({
        label: "Copy to clipboard",
        onSelected: () => api.copy(id),
      })
    }
    actions.push({
      label: "Delete",
      tone: "destructive",
      onSelected: () => api.requestDelete(id),
    })
    return actions
  }

  return (
    <Focusable style={{ maxHeight: "55vh", overflowY: "auto" }}>
      {api.backups.map((backup) => (
        <Field
          key={backup.id}
          label={formatBackupDate(backup.date)}
          description={backup.command || "(empty)"}
          childrenLayout="inline"
        >
          <ActionMenuButton
            label="Backup actions"
            actions={backupActions(backup.id)}
          />
        </Field>
      ))}
    </Focusable>
  )
}
