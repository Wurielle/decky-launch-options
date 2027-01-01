import { Button, IconButton, Stack, Text } from "@chakra-ui/react"
import { ChevronDown, ChevronUp } from "lucide-react"
import { useEffect, useState } from "react"
import { getDebugLog, pickLogFile, readLogFile } from "./desktop-platform"
import { Modal } from "./option-dialog"
import { StateMessage } from "./state-message"
import { useToast } from "./toast"

const runLabel = "Open run log"
const recipeLabel = "Browse recipe logs"

function LogViewer({ path, close }: { path?: string; close: () => void }) {
  const [log, setLog] = useState<Awaited<ReturnType<typeof readLogFile>>>()
  const [error, setError] = useState("")
  useEffect(() => {
    let active = true
    const load = path
      ? readLogFile(path)
      : getDebugLog().then((content) => ({
          path: "",
          content: content ?? "",
          truncated: false,
        }))
    load.then(
      (value) => {
        if (active) setLog(value)
      },
      (reason) => {
        if (active)
          setError(
            path
              ? "Could not open log: " +
                  (reason instanceof Error ? reason.message : String(reason))
              : "Failed to load run log.",
          )
      },
    )
    return () => {
      active = false
    }
  }, [path])
  return (
    <Modal title={path ? recipeLabel : runLabel} close={close}>
      {path && (
        <Text fontSize="sm" overflowWrap="anywhere">
          {log?.path ?? path}
        </Text>
      )}
      {error ? (
        <StateMessage role="alert" color="fg.error">
          {error}
        </StateMessage>
      ) : !log ? (
        <StateMessage role="status">
          {path ? "Loading log…" : "Loading..."}
        </StateMessage>
      ) : !log.content ? (
        <StateMessage>
          {path
            ? "This log is empty."
            : "No run log found. Launch a game to generate one."}
        </StateMessage>
      ) : (
        <>
          {log.truncated && (
            <Text>
              Showing the latest 1 MiB of this log. Older content is omitted.
            </Text>
          )}
          <Text
            as="pre"
            fontFamily="mono"
            fontSize="sm"
            whiteSpace="pre-wrap"
            overflowWrap="anywhere"
          >
            {log.content}
          </Text>
        </>
      )}
    </Modal>
  )
}

export function DeveloperOptions({ usesRunner }: { usesRunner: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const [view, setView] = useState<{ path?: string }>()
  const [browsing, setBrowsing] = useState(false)
  const { toast, notify } = useToast()
  async function browse() {
    setBrowsing(true)
    try {
      const path = await pickLogFile()
      if (path) setView({ path })
    } catch (reason) {
      const body = reason instanceof Error ? reason.message : String(reason)
      if (body !== "User canceled")
        notify({ tone: "error", title: "Could not browse logs", body })
    } finally {
      setBrowsing(false)
    }
  }
  return (
    <Stack gap="2">
      <IconButton
        aria-label="Developer options"
        aria-expanded={expanded}
        variant="outline"
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? <ChevronUp /> : <ChevronDown />}
      </IconButton>
      {expanded && (
        <>
          {usesRunner && (
            <Button variant="outline" onClick={() => setView({})}>
              {runLabel}
            </Button>
          )}
          <Button variant="outline" onClick={browse} disabled={browsing}>
            {browsing ? "Opening logs…" : recipeLabel}
          </Button>
        </>
      )}
      {view && <LogViewer {...view} close={() => setView(undefined)} />}
      {toast}
    </Stack>
  )
}
