import { DialogButton } from "@decky/ui"
import {
  LaunchOptionControl,
  LaunchOptionControls,
} from "../../../components/launch-option-focus"

export function InactiveAutoManageWarning({
  scopeLabel,
  onApply,
  disabled,
}: {
  scopeLabel: string
  onApply?: () => void
  disabled: boolean
}) {
  return (
    <div
      style={{
        marginBottom: 6,
        padding: 12,
        borderRadius: 4,
        border: "1px solid rgba(245, 158, 11, 0.55)",
        background: "rgba(120, 53, 15, 0.35)",
        color: "rgb(253, 230, 138)",
        lineHeight: 1.35,
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      <div>
        <strong>Inactive</strong>
      </div>
      <div>
        {scopeLabel} is off and the DLO command is not present in the app's
        launch options.
      </div>
      {onApply && (
        <LaunchOptionControls>
          <LaunchOptionControl control="value" style={{ flex: 1 }}>
            <DialogButton
              style={{ width: "100%" }}
              disabled={disabled}
              onClick={onApply}
            >
              Apply DLO command
            </DialogButton>
          </LaunchOptionControl>
        </LaunchOptionControls>
      )}
    </div>
  )
}
