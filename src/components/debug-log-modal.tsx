import { ModalRoot } from "@decky/ui"
import { useEffect, useState } from "react"
import { ModalScrollContent } from "./modal-scroll-content"
import { platformAdapter } from "../adapters/decky"

export function DebugLogModal({ onClose }: { onClose: () => void }) {
  const [log, setLog] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    platformAdapter.getDebugLog().then((result) => {
      setLog(result)
      setLoading(false)
    })
  }, [])

  return (
    <ModalRoot onCancel={onClose} bAllowFullSize>
      <ModalScrollContent>
        {loading ? (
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
