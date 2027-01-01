import {
  Box,
  Button,
  Center,
  Flex,
  IconButton,
  SegmentGroup,
  Spinner,
  Textarea,
} from "@chakra-ui/react"
import type { Settings } from "launch-options-core/shared"
import { parseCommandDisplay } from "launch-options-core/utils"
import { Copy } from "lucide-react"
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import styles from "./current-command-content.module.css"
import { DesktopTooltip } from "./desktop-tooltip"
import { windowsTokens } from "./options"
import { previewRunnerCommand } from "./runner"
import { ErrorBanner } from "./state-message"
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

function useCommandPreview(appId: string, source: Settings | string) {
  const [attempt, setAttempt] = useState(0)
  // The settings store replaces the draft on edit. Match by request identity
  // during render so an outdated command is never copyable, even before cleanup.
  const request = useMemo(
    () => (typeof source === "string" ? null : { appId, source, attempt }),
    [appId, source, attempt],
  )
  const [result, setResult] = useState<{
    request: NonNullable<typeof request>
    command?: string
  }>()
  useEffect(() => {
    if (!request) return
    let active = true
    const timer = window.setTimeout(async () => {
      try {
        const command = await previewRunnerCommand(
          request.appId,
          request.source,
        )
        if (active) setResult({ request, command })
      } catch {
        if (active) setResult({ request })
      }
    }, 150)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [request])
  if (typeof source === "string") return { command: source }
  if (result?.request !== request) return {}
  if (typeof result.command !== "string")
    return { retry: () => setAttempt((value) => value + 1) }
  return { command: result.command }
}

export const CurrentCommandContent = memo(function CurrentCommandContent({
  appId,
  source,
  className,
  windowsCommands = false,
  windowsShortcut = false,
}: {
  appId: string
  source: Settings | string
  className?: string
  windowsCommands?: boolean
  windowsShortcut?: boolean
}) {
  const [mode, setMode] = useState(initialMode)
  const { command, retry } = useCommandPreview(appId, source)
  const preview = command?.trim() ? command : windowsShortcut ? "" : "%command%"
  const pending = command === undefined && !retry
  const content = useRef<HTMLDivElement>(null)
  const lastSize = useRef<{ appId: string; height: number }>()

  // Keep the bottom-anchored panel in place only while replacing a result
  // or retrying an error. Settled content always sizes itself.
  useLayoutEffect(() => {
    const node = content.current!
    if (pending) {
      if (lastSize.current?.appId === appId)
        node.style.height = `${lastSize.current.height}px`
      return () => {
        node.style.height = ""
      }
    }
    const measure = () => {
      const { height } = node.getBoundingClientRect()
      if (height) lastSize.current = { appId, height }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [appId, pending])

  return (
    <Flex
      ref={content}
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
      {retry ? (
        <Box px="3" pb="2" overflowY="auto">
          <ErrorBanner message="Failed to load launch command">
            <Button size="xs" onClick={retry}>
              Retry
            </Button>
          </ErrorBanner>
        </Box>
      ) : pending ? (
        <Center flexGrow="1" pb="2">
          <Spinner
            role="status"
            aria-label="Preparing launch command"
            size="sm"
            color="brand.solid"
            _motionReduce={{ animation: "none" }}
          />
        </Center>
      ) : mode === "inline" ? (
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
            {parseCommandDisplay(
              windowsCommands ? windowsTokens(preview) : preview,
            ).map(({ kind, text }, index) => {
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
