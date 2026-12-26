import { isTauri } from "@tauri-apps/api/core"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import type { LibraryState } from "./use-library"

export function useWindowClose({
  dirty,
  operation,
  confirmExit,
}: Pick<LibraryState, "dirty" | "operation" | "confirmExit">) {
  const [error, setError] = useState<string>()
  const latest = useRef({ dirty, operation, confirmExit })
  useLayoutEffect(() => {
    latest.current = { dirty, operation, confirmExit }
  })

  useEffect(() => {
    if (!isTauri()) {
      function warnBeforeLeaving(event: BeforeUnloadEvent) {
        if (!latest.current.dirty) return
        event.preventDefault()
        event.returnValue = true
      }
      window.addEventListener("beforeunload", warnBeforeLeaving)
      return () => window.removeEventListener("beforeunload", warnBeforeLeaving)
    }

    let disposed = false
    let unlisten: (() => void) | undefined
    // Let StrictMode finish its setup/cleanup cycle before registering with Tauri.
    void Promise.resolve()
      .then(async () => {
        if (disposed) return
        const appWindow = getCurrentWindow()
        const stop = await appWindow.onCloseRequested((event) => {
          const current = latest.current
          if (disposed || current.operation === "save") {
            event.preventDefault()
            return
          }
          // Tauri destroys a clean window automatically unless we prevent it here.
          if (!current.dirty) return
          event.preventDefault()
          current.confirmExit(() => {
            void appWindow.destroy().catch((reason) => {
              setError(`Could not close the window. ${reason}`)
            })
          })
        })
        if (disposed) stop()
        else unlisten = stop
      })
      .catch((reason) => {
        if (!disposed)
          setError(`Could not protect unsaved changes on exit. ${reason}`)
      })

    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  return error
}
