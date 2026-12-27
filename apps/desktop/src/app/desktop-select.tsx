import {
  Box,
  Combobox,
  createListCollection,
  Portal,
  Select,
} from "@chakra-ui/react"
import { useState, type ReactNode } from "react"
import { desktopFont } from "./theme"

const choiceItem = {
  flex: "none",
  minH: "8",
  py: "1.5",
  _highlighted: { bg: "bg.emphasized" },
} as const
const choiceText = {
  textBox: "trim-both cap alphabetic",
  overflowWrap: "anywhere",
} as const

type Props = {
  label: string
  items: { value: string; label: string }[]
  value?: string
  onChange: (value: string) => void
  disabled?: boolean
  width?: string
  size?: "sm" | "md"
  icon?: ReactNode
  inSettings?: boolean
}

// Native pickers use OS-controlled popups. Use the same listbox everywhere
// so options have consistent vertical padding in both webviews.
export function DesktopSelect({
  label,
  items,
  value,
  onChange,
  disabled,
  width,
  size = "md",
  icon,
  inSettings,
}: Props) {
  return (
    <Select.Root
      size={size}
      w={width}
      minW="0"
      gap="2"
      flexShrink="0"
      disabled={disabled}
      collection={createListCollection({ items })}
      value={value ? [value] : []}
      onValueChange={({ value }) => {
        if (value[0]) onChange(value[0])
      }}
      positioning={{
        placement: "bottom-end",
        strategy: "fixed",
        hideWhenDetached: true,
      }}
      lazyMount
      unmountOnExit
    >
      {inSettings && <Select.Label>{label}</Select.Label>}
      <Select.Trigger
        fontFamily={desktopFont}
        aria-label={label}
        position="relative"
        bg="bg.control"
        borderColor="border"
        rounded="4px"
        ps={icon ? "9" : undefined}
        gap="2"
      >
        {icon && (
          <Box position="absolute" insetInlineStart="3" display="flex">
            {icon}
          </Box>
        )}
        <Select.ValueText truncate maxW="full" placeholder="None" />
        <Select.Indicator flexShrink="0" boxSize="4" />
      </Select.Trigger>
      <Portal disabled={inSettings}>
        <Select.Positioner>
          {/* Portals lose the app's font and can shift the baseline in WebKit. */}
          <Select.Content
            aria-label={label}
            fontFamily={desktopFont}
            minW="var(--reference-width)"
            maxW="min(420px, 90vw)"
            maxH="min(24rem, var(--available-height))"
          >
            {items.map((item) => (
              <Select.Item key={item.value} item={item} {...choiceItem}>
                <Select.ItemText {...choiceText}>{item.label}</Select.ItemText>
                <Select.ItemIndicator display="flex" flexShrink="0" />
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Positioner>
      </Portal>
    </Select.Root>
  )
}

// Keep the popup in the dialog's focus scope, but position it outside the
// scrollable body so that long suggestion lists can extend past its edges.
export function EditableChoice({
  label,
  choices,
  showHint,
  value,
  onChange,
  onBlur,
  disabled,
}: {
  label: "Group" | "Value ID"
  choices: string[]
  showHint?: boolean
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  disabled: boolean
}) {
  const field = label === "Group" ? "group" : "value ID"
  const [query, setQuery] = useState("")
  const items = choices.filter(
    (name) => name && name.toLowerCase().includes(query),
  )
  return (
    <Combobox.Root
      gap="1"
      collection={createListCollection({ items })}
      disabled={disabled}
      allowCustomValue
      selectionBehavior="preserve"
      onSelect={({ itemValue }) => onChange(itemValue)}
      openOnClick
      inputValue={value}
      value={value ? [value] : []}
      onInputValueChange={({ inputValue, reason }) => {
        setQuery(reason === "input-change" ? inputValue.toLowerCase() : "")
        onChange(inputValue)
      }}
      onOpenChange={({ open }) => {
        if (!open) setQuery("")
      }}
      positioning={{
        strategy: "fixed",
        sameWidth: true,
        hideWhenDetached: true,
      }}
      lazyMount
      unmountOnExit
    >
      <Combobox.Label fontWeight="normal">{label}</Combobox.Label>
      {showHint && (
        <Box fontSize="sm" color="fg.muted">
          {label === "Group"
            ? "Groups this launch option under a named tab"
            : "Launch options sharing the same Value ID are displayed as a dropdown"}
        </Box>
      )}
      <Combobox.Control>
        <Combobox.Input
          placeholder={
            showHint
              ? label === "Group"
                ? "E.g.: Favorites"
                : "E.g.: proton-version"
              : undefined
          }
          bg="bg.control"
          fontFamily={desktopFont}
          userSelect="text"
          onBlur={onBlur}
        />
        <Combobox.IndicatorGroup color="fg.muted">
          <Combobox.ClearTrigger aria-label={`Clear ${field}`} />
          <Combobox.Trigger aria-label={`Show ${field}s`} />
        </Combobox.IndicatorGroup>
      </Combobox.Control>
      <Combobox.Positioner>
        <Combobox.Content
          fontFamily={desktopFont}
          borderWidth="1px"
          borderColor="border"
          maxH="min(24rem, var(--available-height))"
        >
          {items.map((item) => (
            <Combobox.Item key={item} item={item} {...choiceItem}>
              <Combobox.ItemText {...choiceText}>{item}</Combobox.ItemText>
              <Combobox.ItemIndicator flexShrink="0" />
            </Combobox.Item>
          ))}
        </Combobox.Content>
      </Combobox.Positioner>
    </Combobox.Root>
  )
}
