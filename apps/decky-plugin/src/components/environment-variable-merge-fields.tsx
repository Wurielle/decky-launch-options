import { Field, Focusable, TextField } from "@decky/ui"
import type { EnvironmentVariableMerge } from "launch-options-core/shared"

interface EnvironmentVariableMergeFieldsProps {
  data: EnvironmentVariableMerge
  disabled?: boolean
  onChange: (field: "name" | "delimiter", value: string) => void
}

export function EnvironmentVariableMergeFields({
  data,
  disabled,
  onChange,
}: EnvironmentVariableMergeFieldsProps) {
  return (
    <Focusable style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <Focusable>
        <Field childrenLayout={"below"} label={"Environment variable name"}>
          <TextField
            {...{ placeholder: "E.g.: WINEDLLOVERRIDES" }}
            style={{ width: "100%" }}
            value={data.name}
            disabled={disabled}
            onChange={(e) => onChange("name", e.target.value)}
          />
        </Field>
      </Focusable>
      <Focusable>
        <Field
          childrenLayout={"below"}
          label={"Delimiter"}
          description={
            <div style={{ textAlign: "left" }}>
              Used to join values when this variable appears in multiple active
              launch options
            </div>
          }
        >
          <TextField
            {...{ placeholder: "E.g.: ; or ," }}
            style={{ width: "100%" }}
            value={data.delimiter}
            disabled={disabled}
            onChange={(e) => onChange("delimiter", e.target.value)}
          />
        </Field>
      </Focusable>
    </Focusable>
  )
}
