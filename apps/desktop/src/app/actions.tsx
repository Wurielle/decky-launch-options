import { IconButton, Menu, Portal } from "@chakra-ui/react"
import { EllipsisVertical } from "lucide-react"
import { desktopFont } from "./theme"

export function Actions({
  label,
  items,
  disabled,
  size = "xs",
  inDialog,
}: {
  label: string
  items: Record<string, () => void>
  disabled?: boolean
  size?: "xs" | "sm" | "md"
  inDialog?: boolean
}) {
  return (
    <Menu.Root
      positioning={{
        placement: "bottom-end",
        ...(inDialog && { strategy: "fixed", hideWhenDetached: true }),
      }}
      onSelect={({ value }) => items[value]()}
    >
      <Menu.Trigger asChild>
        <IconButton
          variant="ghost"
          size={size}
          // Only launch option rows extend the hit area into their padding.
          my={size === "sm" && !inDialog ? "-0.5" : undefined}
          color="fg.muted"
          aria-label={label}
          disabled={disabled}
        >
          <EllipsisVertical />
        </IconButton>
      </Menu.Trigger>
      <Portal disabled={inDialog}>
        <Menu.Positioner>
          <Menu.Content fontFamily={desktopFont}>
            {Object.keys(items).map((key) => (
              <Menu.Item
                key={key}
                value={key}
                minH="8"
                color={
                  key === "Remove" || key.startsWith("Delete")
                    ? "fg.error"
                    : undefined
                }
              >
                <Menu.ItemText textBox="trim-both cap alphabetic">
                  {key}
                </Menu.ItemText>
              </Menu.Item>
            ))}
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  )
}
