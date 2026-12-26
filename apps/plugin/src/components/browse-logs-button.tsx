import type { LogFile } from "../api"
import { usePlugin } from "./plugin-provider"
import { ButtonItem, ModalRoot, showModal } from "@decky/ui"
import { useEffect, useState } from "react"
import { ModalScrollContent } from "./modal-scroll-content"

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

function LogFileModal({
  path,
  readLogFile,
  onClose,
}: {
  path: string
  readLogFile: (path: string) => Promise<LogFile>
  onClose: () => void
}) {
  const [log, setLog] = useState<LogFile>()
  const [error, setError] = useState("")

  useEffect(() => {
    let active = true
    readLogFile(path).then(
      (result) => {
        if (active) setLog(result)
      },
      (failure) => {
        if (active) setError(errorMessage(failure))
      },
    )
    return () => {
      active = false
    }
  }, [path, readLogFile])

  return (
    <ModalRoot onCancel={onClose} bAllowFullSize>
      <ModalScrollContent>
        <div>
          <p
            style={{ fontSize: "14px", overflowWrap: "anywhere", marginTop: 0 }}
          >
            {log?.path ?? path}
          </p>
          {error ? (
            <p role="alert">Could not open log: {error}</p>
          ) : !log ? (
            <p role="status">Loading log…</p>
          ) : (
            <>
              {log.truncated && (
                <p>
                  Showing the latest 1 MiB of this log. Older content is
                  omitted.
                </p>
              )}
              <pre
                style={{
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  margin: 0,
                }}
              >
                {log.content || "This log is empty."}
              </pre>
            </>
          )}
        </div>
      </ModalScrollContent>
    </ModalRoot>
  )
}

export function BrowseLogsButton() {
  const { platform, onNotify } = usePlugin()
  const [isBrowsing, setIsBrowsing] = useState(false)
  const browseLogs = async () => {
    setIsBrowsing(true)
    try {
      const path = await platform.pickLogFile()
      if (!path) return
      const modal = showModal(
        <LogFileModal
          path={path}
          readLogFile={platform.readLogFile}
          onClose={() => modal.Close()}
        />,
      )
    } catch (error) {
      // Decky's native picker rejects its promise when dismissed.
      if (errorMessage(error) !== "User canceled") {
        onNotify({
          tone: "error",
          title: "Could not browse logs",
          body: errorMessage(error),
        })
      }
    } finally {
      setIsBrowsing(false)
    }
  }

  return (
    <ButtonItem layout="below" disabled={isBrowsing} onClick={browseLogs}>
      {isBrowsing ? "Opening logs…" : "Browse recipe logs"}
    </ButtonItem>
  )
}
