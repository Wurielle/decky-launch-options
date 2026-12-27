import { Box, createListCollection, Portal, Select } from "@chakra-ui/react"
import type { ReactNode } from "react"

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
            fontFamily="'Inter Variable', sans-serif"
            minW="var(--reference-width)"
            maxW="min(420px, 90vw)"
            maxH="min(24rem, var(--available-height))"
          >
            {items.map((item) => (
              <Select.Item
                key={item.value}
                item={item}
                flex="none"
                minH="8"
                py="1.5"
                _highlighted={{ bg: "bg.emphasized" }}
              >
                <Select.ItemText
                  textBox="trim-both cap alphabetic"
                  overflowWrap="anywhere"
                >
                  {item.label}
                </Select.ItemText>
                <Select.ItemIndicator display="flex" flexShrink="0" />
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Positioner>
      </Portal>
    </Select.Root>
  )
}
