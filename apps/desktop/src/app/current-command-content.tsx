import { Box, Flex, IconButton, SegmentGroup, Textarea } from "@chakra-ui/react"
import { parseCommandDisplay } from "launch-options-core/utils"
import { Copy } from "lucide-react"
import { memo, useEffect, useRef, useState } from "react"
import styles from "./current-command-content.module.css"
import { DesktopTooltip } from "./desktop-tooltip"
import { Toast } from "./toast"

const preference = "dlo.desktop.currentCommandMode"

function initialMode() {
  try {
    if (localStorage.getItem(preference) === "inline") return "inline"
  } catch {
    // Storage can be disabled in the webview.
  }
  return "pretty"
}

function InlineCommand({ command }: { command: string }) {
  const field = useRef<HTMLTextAreaElement>(null)
  const request = useRef(0)
  const [feedback, setFeedback] = useState<{
    id: number
    status: "success" | "error"
  }>()

  useEffect(() => {
    setFeedback(undefined)
    return () => {
      // Ignore a pending clipboard result after editing or leaving Inline.
      request.current++
    }
  }, [command])

  useEffect(() => {
    if (!feedback) return
    const timer = window.setTimeout(() => setFeedback(undefined), 2500)
    return () => window.clearTimeout(timer)
  }, [feedback])

  async function copy() {
    const id = ++request.current
    setFeedback(undefined)
    try {
      // A textarea normalizes line endings. Copy the original preview instead.
      await navigator.clipboard.writeText(command)
      if (id === request.current) setFeedback({ id, status: "success" })
    } catch {
      if (id !== request.current) return
      setFeedback({ id, status: "error" })
      field.current?.focus({ preventScroll: true })
      field.current?.select()
    }
  }

  return (
    <Flex minH="0" gap="2" px="3" pt="1" pb="2">
      <Textarea
        ref={field}
        aria-label="Launch command preview"
        readOnly
        spellCheck={false}
        value={command}
        rows={2}
        resize="none"
        flex="1"
        minH="9"
        bg="bg.control"
        fontFamily="mono"
        fontSize="sm"
        lineHeight="22px"
        py="3px"
        overflowY="auto"
        css={{ fieldSizing: "content" }}
      />
      <DesktopTooltip label="Copy to clipboard">
        <IconButton
          aria-label="Copy to clipboard"
          variant="outline"
          size="sm"
          disabled={!command}
          onClick={copy}
        >
          <Copy />
        </IconButton>
      </DesktopTooltip>
      {feedback && (
        <Toast
          key={feedback.id}
          tone={feedback.status}
          title={
            feedback.status === "success"
              ? "Copied to clipboard"
              : "Copy failed. Use Ctrl+C."
          }
        />
      )}
    </Flex>
  )
}

export const CurrentCommandContent = memo(function CurrentCommandContent({
  command,
  className,
  windowsShortcut = false,
}: {
  command: string
  className?: string
  windowsShortcut?: boolean
}) {
  const [mode, setMode] = useState(initialMode)
  const preview = command.trim() ? command : windowsShortcut ? "" : "%command%"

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
        layerStyle="viewSelector"
        alignSelf="start"
        mx="3"
        mb="1"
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
          color="fg.muted"
          _hover={{ color: "fg" }}
          _checked={{ bg: "bg.emphasized", color: "brand.emphasis" }}
        />
      </SegmentGroup.Root>
      {mode === "inline" ? (
        <InlineCommand command={preview} />
      ) : (
        <Box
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
          <ol className={styles.parts}>
            {!preview && (
              <li>
                <span data-kind="default">Default</span>
              </li>
            )}
            {parseCommandDisplay(preview).map(({ kind, text }, index) => {
              const isDefault = kind === "command" && text === "%command%"
              return (
                <li key={index}>
                  <span data-kind={isDefault ? "default" : kind}>
                    {isDefault ? "Default" : kind}
                  </span>
                  <code>{isDefault ? <strong>{text}</strong> : text}</code>
                </li>
              )
            })}
          </ol>
        </Box>
      )}
    </Flex>
  )
})
