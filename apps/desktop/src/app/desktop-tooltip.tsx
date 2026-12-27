import { Portal, Span, Tooltip } from "@chakra-ui/react"
import type { ReactElement } from "react"
import { desktopFont } from "./theme"

export function DesktopTooltip({
  label,
  children,
}: {
  label: string
  children: ReactElement
}) {
  return (
    <Tooltip.Root closeDelay={0} positioning={{ placement: "top" }}>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Portal>
        <Tooltip.Positioner>
          <Tooltip.Content
            bg="bg.control"
            color="fg"
            fontFamily={desktopFont}
            fontSize="sm"
            lineHeight="18px"
            p="1.5"
            maxW="min(20rem, 100vw - 16px)"
            overflowWrap="anywhere"
            rounded="4px"
            borderWidth="1px"
            borderColor="border"
          >
            {/* Center Inter's ink within each line without shifting the box. */}
            <Span lineHeight="16px" verticalAlign="1px">
              {label}
            </Span>
          </Tooltip.Content>
        </Tooltip.Positioner>
      </Portal>
    </Tooltip.Root>
  )
}
