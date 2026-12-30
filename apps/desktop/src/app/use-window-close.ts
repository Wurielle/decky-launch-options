import { invoke, isTauri } from "@tauri-apps/api/core"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import type { LibraryState } from "./use-library"

export function useWindowClose(
  state: LibraryState,
  flushPreferences: () => Promise<unknown> | undefined,
) {
  const latest = useRef({ state, flushPreferences })
  const [error, setError] = useState<string>()
  useLayoutEffect(() => {
    latest.current = { state, flushPreferences }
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
          if (disposed) return
          event.preventDefault()
          if (closing) return
          closing = true
          setError(undefined)
          try {
            await Promise.all([
              latest.current.state.flush(),
              latest.current.flushPreferences(),
            ])
            await invoke("finish_window_close")
          } catch (reason) {
            setError("Could not finish saving. " + String(reason))
            try {
              await invoke("cancel_window_close")
            } catch (cancelError) {
              setError(String(cancelError))
            }
          } finally {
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
