import {
  Box,
  HStack,
  Input,
  Stack,
  Text,
  createListCollection,
  Portal,
  Select,
} from "@chakra-ui/react"
import { useId, type ReactNode } from "react"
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
  inDialog?: boolean
  placeholder?: string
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
  inDialog,
  placeholder = "None",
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
        <Select.ValueText truncate maxW="full" placeholder={placeholder} />
        <Select.Indicator flexShrink="0" boxSize="4" />
      </Select.Trigger>
      <Portal disabled={inSettings || inDialog}>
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

// Quick select is a shortcut for the text field. It always returns to its
// prompt, and None clears the field even when no existing choices remain.
export function EditableChoice({
  label,
  choices,
  description,
  value,
  onChange,
  onBlur,
  disabled,
  error,
  inDialog,
}: {
  label: "Group" | "Value ID"
  choices: string[]
  description?: string
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  disabled: boolean
  error?: string
  inDialog: boolean
}) {
  const id = useId()
  const group = label === "Group"
  return (
    <Stack fontSize="sm" gap="1">
      <label htmlFor={id}>{label}</label>
      <Text id={id + "-hint"} color="fg.muted">
        {description ??
          (group
            ? "Groups this launch option under a named tab"
            : "Launch options sharing the same Value ID are displayed as a dropdown")}
      </Text>
      <HStack gap="2">
        <Input
          id={id}
          aria-describedby={id + (error ? "-error" : "-hint")}
          aria-invalid={!!error || undefined}
          placeholder={group ? "E.g.: Favorites" : "E.g.: proton-version"}
          bg="bg.control"
          minW="0"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          disabled={disabled}
        />
        <DesktopSelect
          label={label + " Quick select"}
          placeholder="Quick select"
          width="max(140px, 30%)"
          inDialog={inDialog}
          disabled={disabled}
          items={choices.map((choice, index) => ({
            value: String(index),
            label: choice || "None",
          }))}
          onChange={(index) => {
            onChange(choices[Number(index)])
            onBlur?.()
          }}
        />
      </HStack>
      {error && (
        <Text
          id={id + "-error"}
          role="alert"
          color="fg.error"
          overflowWrap="anywhere"
        >
          {error}
        </Text>
      )}
    </Stack>
  )
}
