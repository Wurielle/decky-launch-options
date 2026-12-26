import { DialogButton, Field, Focusable, Toggle } from "@decky/ui"
import { useCallback, useState } from "react"
import { FaArrowDown, FaArrowUp } from "react-icons/fa"
import type { connectLaunchOptionEditor } from "launch-options-core/machines"
import { valueLabel } from "launch-options-core/machines/launch-option-editor"
import { LaunchOptionActionButton } from "./launch-option-action-button"
import {
  LaunchOptionControl,
  LaunchOptionControls,
  LaunchOptionFocusProvider,
  useLaunchOptionFocus,
} from "./launch-option-focus"

interface FocusTarget {
  id: string
  version: number
}

interface DropdownValueListProps {
  api: ReturnType<typeof connectLaunchOptionEditor>
  onEdit: (id: string) => void
}

export function DropdownValueList(props: DropdownValueListProps) {
  return (
    <LaunchOptionFocusProvider>
      <DropdownValueRows {...props} />
    </LaunchOptionFocusProvider>
  )
}

function DropdownValueRows({ api, onEdit }: DropdownValueListProps) {
  const { setControl } = useLaunchOptionFocus()
  const { siblings } = api
  const activeColor = "oklch(80.9% 0.105 251.813)"
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null)
  const focusTargetId = focusTarget?.id ?? null
  const setFocusTargetId = useCallback((id: string) => {
    setFocusTarget((target) => ({
      id,
      version: (target?.version ?? 0) + 1,
    }))
  }, [])

  return (
    <Focusable style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ fontWeight: "bold" }}>Dropdown values</div>
      <div key={focusTarget?.version ?? 0}>
        {siblings.map((sibling, index) => {
          const focusId = `dropdown-value:${sibling.id}`
          const fallback = api.fallbackControl(sibling)
          const description = (
            <span style={{ color: "oklch(55.4% 0.046 257.417)" }}>
              {sibling.on && (
                <span
                  style={{
                    color: fallback.checked ? activeColor : undefined,
                  }}
                >
                  {sibling.on}
                </span>
              )}
              {!sibling.on && "None"}
              {fallback.requiresSelection && " · Requires explicit selection"}
            </span>
          )

          return (
            <Field
              key={sibling.id}
              label={valueLabel(sibling)}
              description={description}
              childrenLayout={"inline"}
            >
              <LaunchOptionControls autoFocus={focusTargetId === focusId}>
                {fallback.checked && <div>Default</div>}
                <LaunchOptionControl control="value">
                  <Toggle
                    value={fallback.checked}
                    disabled={fallback.disabled}
                    onChange={(value) => {
                      setControl("value")
                      setFocusTargetId(focusId)
                      api.setFallback(sibling.id, value)
                    }}
                  />
                </LaunchOptionControl>
                {([-1, 1] as const).map((direction) => {
                  const target = siblings[index + direction]
                  const Icon = direction === -1 ? FaArrowUp : FaArrowDown
                  const action = direction === -1 ? "up" : "down"

                  return (
                    <LaunchOptionControl key={direction} control={action}>
                      <DialogButton
                        disabled={!target}
                        style={{
                          minWidth: 40,
                          width: 40,
                          height: 40,
                          flexShrink: 0,
                          padding: 0,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                        onClick={() => {
                          if (!target) return
                          // Remounting resets the row's focus history. Restore the
                          // arrow, or the opposite arrow if this move disables it.
                          const canMoveAgain = !!siblings[index + 2 * direction]
                          setControl(
                            canMoveAgain
                              ? action
                              : action === "up"
                                ? "down"
                                : "up",
                          )
                          setFocusTargetId(focusId)
                          api.moveValue(sibling.id, direction)
                        }}
                      >
                        <Icon />
                      </DialogButton>
                    </LaunchOptionControl>
                  )
                })}
                <LaunchOptionControl control="actions">
                  <LaunchOptionActionButton
                    onEdit={() => {
                      if (api.canEditValue(sibling.id)) onEdit(sibling.id)
                    }}
                    onDuplicate={() => api.duplicateValue(sibling.id)}
                    onDelete={() => api.requestDeleteValue(sibling.id)}
                  />
                </LaunchOptionControl>
              </LaunchOptionControls>
            </Field>
          )
        })}
      </div>
    </Focusable>
  )
}
