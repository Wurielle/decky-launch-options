import { Dropdown, Field, Toggle } from "@decky/ui"
import type { SingleDropdownOption } from "@decky/ui/dist/components/Dropdown"
import { LaunchOptionActionButton } from "../../../components/launch-option-action-button"
import {
  LaunchOptionControl,
  LaunchOptionControls,
} from "../../../components/launch-option-focus"
import type { connectAppLaunchOptions } from "launch-options-core/machines"

type AppApi = ReturnType<typeof connectAppLaunchOptions>
type Row = AppApi["localItems"][number]

const activeColor = "oklch(80.9% 0.105 251.813)"

export function optionLabel(name: string, group?: string) {
  if (!group) return name
  return (
    <span
      style={{
        display: "flex",
        flexDirection: "column",
        overflowWrap: "anywhere",
      }}
    >
      <span style={{ fontSize: 12, fontWeight: "normal", opacity: 0.7 }}>
        {group}
      </span>
      {name}
    </span>
  )
}

function commandDescription({
  launchOption,
  isChecked,
  selectedOption,
  isActive,
  command,
}: Row) {
  if (launchOption.valueId) {
    return isActive ? (
      <span style={{ color: activeColor }}>ON: {command}</span>
    ) : (
      selectedOption?.valueName || selectedOption?.name || "None"
    )
  }
  const on = launchOption.on.trim()
  const off = launchOption.off.trim()
  return (
    <>
      {on && (
        <span
          style={{ color: isActive && isChecked ? activeColor : undefined }}
        >
          ON: {on}
        </span>
      )}
      {on && off && " | "}
      {off && (
        <span
          style={{ color: isActive && !isChecked ? activeColor : undefined }}
        >
          OFF: {off}
        </span>
      )}
      {!on && !off && "None"}
    </>
  )
}

export function LaunchOptionList({
  api,
  items,
  showGroup,
  focusTargetId,
  onFocusTarget,
  onEdit,
}: {
  api: AppApi
  items: Row[]
  showGroup?: boolean
  focusTargetId?: string
  onFocusTarget: (id: string) => void
  onEdit: (id: string) => void
}) {
  return items.map((row) => {
    const { launchOption, choices, selectedId, actionTargetId } = row
    const { valueId, id } = launchOption
    const focusId = valueId ? `value-id:${valueId}` : `launch-option:${id}`
    return (
      <Field
        key={focusId}
        indentLevel={row.indentLevel}
        label={
          showGroup
            ? optionLabel(
                row.indentLevel ? row.displayName : launchOption.name,
                launchOption.group,
              )
            : row.displayName
        }
        description={
          api.showCommands ? (
            <span style={{ color: "oklch(55.4% 0.046 257.417)" }}>
              {commandDescription(row)}
            </span>
          ) : undefined
        }
        childrenLayout="inline"
      >
        <LaunchOptionControls autoFocus={focusTargetId === focusId}>
          <LaunchOptionControl
            control="value"
            style={valueId ? { flex: 1 } : undefined}
          >
            {valueId ? (
              <div
                style={{
                  display: "flex",
                  justifyContent: "stretch",
                  minWidth: 200,
                }}
              >
                <Dropdown
                  rgOptions={choices.map((option) => ({
                    data: option.id,
                    label:
                      (option.valueName || option.on || option.name) +
                      "\u00A0\u00A0",
                  }))}
                  selectedOption={selectedId}
                  strDefaultLabel="None"
                  onChange={(option: SingleDropdownOption) => {
                    onFocusTarget(focusId)
                    api.selectValueId(valueId, option.data)
                  }}
                />
              </div>
            ) : (
              <Toggle
                value={row.isChecked}
                onChange={(value) => {
                  onFocusTarget(focusId)
                  api.toggleOption(id, value)
                }}
              />
            )}
          </LaunchOptionControl>
          <LaunchOptionControl control="actions">
            <LaunchOptionActionButton
              onEdit={() => {
                if (api.canEditOption(actionTargetId)) onEdit(actionTargetId)
              }}
              onDuplicate={() => api.duplicateOption(actionTargetId)}
              onHide={() => api.hideOption(launchOption)}
              onHideWithChildren={
                row.hasChildren
                  ? () => api.hideOption(launchOption, true)
                  : undefined
              }
              onDelete={() => api.requestDeleteOption(actionTargetId)}
            />
          </LaunchOptionControl>
        </LaunchOptionControls>
      </Field>
    )
  })
}
