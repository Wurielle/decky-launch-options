import { Box, Flex, SegmentGroup } from "@chakra-ui/react"
import { parseCommandDisplay } from "launch-options-core/utils"
import { memo, useState } from "react"
import styles from "./current-command-content.module.css"

const preference = "dlo.desktop.currentCommandMode"

function initialMode() {
  try {
    if (localStorage.getItem(preference) === "inline") return "inline"
  } catch {
    // Storage can be disabled in the webview.
  }
  return "pretty"
}

export const CurrentCommandContent = memo(function CurrentCommandContent({
  command,
  className,
}: {
  command: string
  className?: string
}) {
  const [mode, setMode] = useState(initialMode)
  const parts = mode === "pretty" ? parseCommandDisplay(command) : []

  return (
    <Flex
      className={className}
      data-mode={mode}
      direction="column"
      minH="0"
      minW="0"
    >
      <SegmentGroup.Root
        aria-label="Launch command view"
        size="xs"
        alignSelf="start"
        flexShrink="0"
        mx="3"
        mb="1"
        p="0.5"
        bg="#0d1928"
        value={mode}
        onValueChange={({ value }) => {
          if (value !== "inline" && value !== "pretty") return
          setMode(value)
          try {
            localStorage.setItem(preference, value)
          } catch {
            // Keep the selected mode usable without persistence.
          }
        }}
      >
        <SegmentGroup.Items
          items={[
            { value: "pretty", label: "Pretty" },
            { value: "inline", label: "Inline" },
          ]}
          className={styles.mode}
          color="#b2c5d8"
          _hover={{ color: "white" }}
          _checked={{ bg: "#1c4262", color: "#c8edff" }}
        />
      </SegmentGroup.Root>
      <Box
        key={mode}
        role="region"
        aria-label="Launch command preview"
        tabIndex={0}
        minH="0"
        overflowY="auto"
        overflowWrap="anywhere"
        fontFamily="mono"
        fontSize="sm"
        whiteSpace="pre-wrap"
        px="3"
        pt="1"
        pb="2"
      >
        {parts.length ? (
          <ol className={styles.parts}>
            {parts.map(({ kind, text }, index) => (
              <li key={index}>
                <span data-kind={kind}>{kind}</span>
                <code>{text}</code>
              </li>
            ))}
          </ol>
        ) : (
          command || "(empty)"
        )}
      </Box>
    </Flex>
  )
})
