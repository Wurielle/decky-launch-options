import { ModalRoot } from "@decky/ui"
import { useEffect, useState } from "react"
import { ModalScrollContent } from "./modal-scroll-content"
import { usePlugin } from "./plugin-provider"

export function DebugLogModal({ onClose }: { onClose: () => void }) {
  const { platform } = usePlugin()
  const [log, setLog] = useState<string | null>()

  useEffect(() => {
    void platform
      .getDebugLog()
      .then(setLog, () => setLog("Failed to load run log."))
  }, [platform])

  return (
    <ModalRoot onCancel={onClose} bAllowFullSize>
      <ModalScrollContent>
        {log === undefined ? (
          <div>Loading...</div>
        ) : log ? (
          <pre
            style={{
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              margin: 0,
            }}
          >
            {log}
          </pre>
        ) : (
          <div>No run log found. Launch a game to generate one.</div>
        )}
      </ModalScrollContent>
    </ModalRoot>
  )
}
