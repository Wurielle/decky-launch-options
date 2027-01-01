import {
  DialogButton,
  Dropdown,
  Field,
  Focusable,
  TextField,
  ToggleField,
} from "@decky/ui"
import { SingleDropdownOption } from "@decky/ui/dist/components/Dropdown"
import { useStore } from "@tanstack/react-store"
import { useState } from "react"
import { FaChevronDown, FaChevronUp } from "react-icons/fa"
import type { connectLaunchOptionEditor } from "launch-options-core/machines"
import { quickSelectChoices } from "launch-options-core/machines/launch-option-editor"
import {
  LaunchOptionControl,
  LaunchOptionControls,
  LaunchOptionFocusProvider,
  useLaunchOptionFocus,
} from "./launch-option-focus"
import { useConfirmation, usePlugin } from "./plugin-provider"

const quickSelectLabel = "Quick select\u00A0\u00A0"

type EditorApi = ReturnType<typeof connectLaunchOptionEditor>

export const deleteLabel = (group: boolean) =>
  group ? "Remove launch options" : "Remove launch option"

function confirmationDialog(pending: EditorApi["pendingConfirmation"]) {
  if (!pending) return null
  if (pending.type === "globalEnable") {
    return {
      title: "Enable globally",
      description: pending.createValueId
        ? `Creating this value will make it the global default for "${pending.createValueId}" and clear all per-app selections for that dropdown. Continue?`
        : "This will clear all per-app selections for this launch option. Do you want to continue?",
      okText: "Confirm",
      cancelText: "Cancel",
    }
  }

  const count =
    pending.type === "delete" && pending.deleteGroup ? pending.ids.length : null
  return {
    title: deleteLabel(count !== null),
    description:
      count !== null
        ? `Do you want to remove ${count} launch option${count === 1 ? "" : "s"}?`
        : pending.type === "deleteValue" || pending.valueId
          ? `Do you want to remove the "${pending.name}" dropdown value?`
          : `Do you want to remove the "${pending.name}" launch option?`,
    okText: "Confirm",
    cancelText: "Cancel",
  }
}

function QuickSelectField({
  label,
  disabled,
  description,
  placeholder,
  value,
  options,
  restoreFocus,
  onQuickSelect,
  onChange,
  onBlur,
}: {
  label: string
  disabled?: boolean
  description: string
  placeholder: string
  value: string
  options: string[]
  restoreFocus: boolean
  onQuickSelect?: () => void
  onChange: (value: string) => void
  onBlur?: () => void
}) {
  const { setControl } = useLaunchOptionFocus()
  const [version, setVersion] = useState(0)

  return (
    <Focusable style={{ minWidth: 240 }}>
      <Field
        childrenLayout="below"
        label={label}
        description={<div style={{ textAlign: "left" }}>{description}</div>}
      >
        <LaunchOptionControls
          key={version}
          autoFocus={restoreFocus && version > 0}
        >
          <LaunchOptionControl
            control="value"
            style={{ flex: "0 0 calc(70% - 5px)" }}
          >
            <TextField
              {...{ placeholder }}
              style={{ width: "100%" }}
              value={value}
              disabled={disabled}
              onChange={(event) => onChange(event.target.value)}
              onBlur={onBlur}
            />
          </LaunchOptionControl>
          <LaunchOptionControl
            control="quick-select"
            style={{ flex: "0 0 calc(30% - 5px)" }}
          >
            <Dropdown
              disabled={disabled}
              rgOptions={options.map((data) => ({
                data,
                label: `${data || "None"}\u00A0\u00A0`,
              }))}
              selectedOption={undefined}
              strDefaultLabel={quickSelectLabel}
              onChange={(option: SingleDropdownOption) => {
                setControl("quick-select")
                onQuickSelect?.()
                onChange(option.data)
                onBlur?.()
                // Reset this picker to its prompt and restore its row's focus.
                setVersion((current) => current + 1)
              }}
            />
          </LaunchOptionControl>
        </LaunchOptionControls>
      </Field>
    </Focusable>
  )
}

interface GroupFieldProps {
  value: string
  disabled?: boolean
  onChange: (value: string) => void
  description?: string
  restoreFocus?: boolean
  onQuickSelect?: () => void
}

// The separate group-rename dialog has no launch option editor.
export function LaunchOptionGroupField(props: GroupFieldProps) {
  const { settings } = usePlugin()
  const options = useStore(settings.store, (state) => state.launchOptions)
  return (
    <GroupField {...props} options={quickSelectChoices(options, "group")} />
  )
}

function GroupField({
  value,
  disabled,
  options,
  onChange,
  description = "Groups this launch option under a named tab",
  restoreFocus = true,
  onQuickSelect,
}: GroupFieldProps & { options: string[] }) {
  return (
    <QuickSelectField
      label="Group"
      disabled={disabled}
      description={description}
      placeholder="E.g.: Favorites"
      value={value}
      options={options}
      restoreFocus={restoreFocus}
      onQuickSelect={onQuickSelect}
      onChange={onChange}
    />
  )
}

export function LaunchOptionFields({ api }: { api: EditorApi }) {
  const { data, setField, hidePerValue, showAdvanced } = api
  useConfirmation(api, confirmationDialog(api.pendingConfirmation))
  const [quickSelectFocus, setQuickSelectFocus] = useState<{
    id: string
    field: "group" | "valueId"
  } | null>(null)
  if (!data) return null
  const fallback = api.fallbackControl(data)

  return (
    <Focusable style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <Focusable>
        <ToggleField
          // Remount Decky's optimistic toggle when a confirmation is requested.
          key={api.confirmationId}
          label={"Enable globally"}
          checked={api.enableGlobally}
          disabled={api.submitting}
          onChange={(value) => setField("enableGlobally", value)}
        />
      </Focusable>
      <Focusable>
        <Field childrenLayout={"below"} label={"Name"}>
          <TextField
            {...{ placeholder: "E.g.: Steam Deck Mode" }}
            style={{ width: "100%" }}
            value={data.name}
            disabled={api.submitting}
            onChange={(e) => setField("name", e.target.value)}
          />
        </Field>
      </Focusable>
      {!hidePerValue && (
        <Focusable>
          <Field childrenLayout={"below"} label={"On command"}>
            <TextField
              {...{
                placeholder:
                  "E.g.: SteamDeck=1 ~/script/install %command% -novid",
              }}
              style={{ width: "100%" }}
              value={data.on}
              disabled={api.submitting}
              onChange={(e) => setField("on", e.target.value)}
            />
          </Field>
        </Focusable>
      )}
      {!hidePerValue && (
        <Focusable>
          <Field childrenLayout={"below"} label={"Off command"}>
            <TextField
              {...{
                placeholder:
                  "E.g.: SteamDeck=0 ~/script/uninstall %command% -novid",
              }}
              style={{ width: "100%" }}
              value={data.off}
              disabled={api.submitting}
              onChange={(e) => setField("off", e.target.value)}
            />
          </Field>
        </Focusable>
      )}
      <DialogButton onClick={api.toggleAdvanced}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "8px",
          }}
        >
          <span>Advanced</span>{" "}
          {showAdvanced ? <FaChevronUp /> : <FaChevronDown />}
        </div>
      </DialogButton>
      {showAdvanced && (
        <>
          <LaunchOptionFocusProvider key={data.id}>
            <GroupField
              options={api.groupOptions}
              value={data.group}
              disabled={api.submitting}
              restoreFocus={
                quickSelectFocus?.id === data.id &&
                quickSelectFocus.field === "group"
              }
              onQuickSelect={() =>
                setQuickSelectFocus({ id: data.id, field: "group" })
              }
              onChange={(value) => setField("group", value)}
            />
            <QuickSelectField
              label="Value ID"
              description="Launch options sharing the same Value ID are displayed as a dropdown"
              placeholder="E.g.: proton-version"
              value={data.valueId}
              disabled={api.submitting}
              options={api.valueIdOptions}
              restoreFocus={
                quickSelectFocus?.id === data.id &&
                quickSelectFocus.field === "valueId"
              }
              onQuickSelect={() =>
                setQuickSelectFocus({ id: data.id, field: "valueId" })
              }
              onChange={(value) => setField("valueId", value)}
              onBlur={api.blurValueId}
            />
          </LaunchOptionFocusProvider>
          {!hidePerValue && (
            <Focusable>
              <Field
                childrenLayout={"below"}
                label={"Value Name"}
                description={
                  <div style={{ textAlign: "left" }}>
                    Display name shown in the dropdown
                  </div>
                }
              >
                <TextField
                  {...{ placeholder: "E.g.: Version 7" }}
                  style={{ width: "100%" }}
                  value={data.valueName}
                  disabled={api.submitting}
                  onChange={(e) => setField("valueName", e.target.value)}
                />
              </Field>
            </Focusable>
          )}
          {!hidePerValue && (
            <Focusable>
              <ToggleField
                label={"Set as fallback value"}
                checked={fallback.checked}
                disabled={fallback.disabled}
                description={
                  fallback.requiresSelection
                    ? "This preset value requires explicit selection and cannot be a fallback."
                    : !data.valueId
                      ? "Enter a Value ID to set a dropdown fallback."
                      : "Selected by default in the dropdown when no other value is chosen"
                }
                onChange={(value) => setField("fallbackValue", value)}
              />
            </Focusable>
          )}
          <Focusable>
            <Field
              childrenLayout={"below"}
              label={"Priority"}
              description={
                <div style={{ textAlign: "left" }}>
                  Higher values run first; negative values run closer to
                  %command%
                </div>
              }
            >
              <TextField
                {...{ placeholder: "0" }}
                style={{ width: "100%" }}
                value={api.priorityInput}
                disabled={api.submitting}
                onChange={(e) => api.setPriorityInput(e.target.value)}
                onBlur={api.blurPriority}
              />
            </Field>
          </Focusable>
        </>
      )}
    </Focusable>
  )
}
