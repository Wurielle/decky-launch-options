import { invoke, isTauri } from "@tauri-apps/api/core"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import type { LibraryState } from "./use-library"
import type { DesktopPreferences } from "./desktop-preferences"

export function useWindowClose(
  state: LibraryState,
  desktop: DesktopPreferences,
) {
  const latest = useRef({ state, desktop })
  const [error, setError] = useState<string>()
  useLayoutEffect(() => {
    latest.current = { state, desktop }
  })
  useEffect(() => {
    setError(undefined)
  }, [state.session, state.catalog])
  useEffect(() => {
    if (!isTauri()) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void Promise.resolve()
      .then(async () => {
        if (disposed) return
        const win = getCurrentWindow()
        const stop = await win.onCloseRequested(async (event) => {
          if (disposed) return
          event.preventDefault()
          const { windowAction } = latest.current.desktop
          if (windowAction.current === "close") return
          // A tray Quit also sets native intent. Clear it if installation
          // has already taken ownership of the restart.
          if (windowAction.current === "install") {
            await invoke("cancel_window_close").catch((reason) =>
              setError(String(reason)),
            )
            return
          }
          windowAction.current = "close"
          setError(undefined)
          try {
            // Settings can close while its save is pending. Drain the active
            // editor last so edits made during that wait are included.
            await latest.current.desktop.flush()
            await latest.current.state.flush()
            await invoke("finish_window_close")
          } catch (reason) {
            setError("Could not finish saving. " + String(reason))
            try {
              await invoke("cancel_window_close")
            } catch (cancelError) {
              setError(String(cancelError))
            }
          } finally {
            windowAction.current = undefined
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
