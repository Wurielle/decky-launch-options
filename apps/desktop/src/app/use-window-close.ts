import { isTauri } from "@tauri-apps/api/core"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import type { LibraryState } from "./use-library"

export function useWindowClose(state: LibraryState) {
  const latest = useRef(state)
  const [error, setError] = useState<string>()
  useLayoutEffect(() => {
    latest.current = state
  })
  useEffect(() => {
    setError(undefined)
  }, [state.session, state.catalog])
  useEffect(() => {
    if (!isTauri()) return
    let disposed = false
    let closing = false
    let unlisten: (() => void) | undefined
    void Promise.resolve()
      .then(async () => {
        if (disposed) return
        const win = getCurrentWindow()
        const stop = await win.onCloseRequested(async (event) => {
          if (disposed || (!latest.current.session && !latest.current.catalog))
            return
          event.preventDefault()
          if (closing) return
          closing = true
          try {
            const finishDraft = latest.current.beforeWindowClose.current
            if (finishDraft && !(await finishDraft())) {
              closing = false
              return
            }
            await latest.current.flush()
            await win.destroy()
          } catch (reason) {
            setError("Could not finish saving. " + String(reason))
            closing = false
          }
        })
        if (disposed) stop()
        else unlisten = stop
      })
      .catch((reason) => setError(String(reason)))
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])
  return error
}
