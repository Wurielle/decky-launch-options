import { readRunner, type RunnerSnapshot } from "./runner"
import { useEffect, useRef, useState } from "react"
import { openCore, type DesktopCore } from "./desktop-core"
import { getLibrary, readOptions, type LibrarySnapshot } from "./steam"
import type { Notification } from "launch-options-core/adapters"

export function useLibrary() {
  const [library, setLibrary] = useState<LibrarySnapshot>()
  const [showRedists, setShowRedists] = useState(false)
  const [selectedId, setSelectedId] = useState<number>()
  const [operation, setOperation] = useState<
    "refresh" | "background" | "read" | "idle"
  >("refresh")
  const [notice, setNotice] = useState<string>()
  const [libraryError, setLibraryError] = useState<string>()
  const [session, setSession] = useState<DesktopCore>()
  const active = useRef<DesktopCore>()
  const beforeWindowClose = useRef<() => Promise<boolean>>()
  const request = useRef(0)
  const game = library?.games.find((item) => item.appId === selectedId)
  const locked = operation === "refresh" || operation === "background"
  const editable = !!(
    session &&
    library?.canWrite &&
    library.activeUser &&
    !libraryError &&
    operation === "idle"
  )

  function update(appId: number, launchOptions: string) {
    setLibrary(
      (prev) =>
        prev && {
          ...prev,
          games: prev.games.map((item) =>
            item.appId === appId ? { ...item, launchOptions } : item,
          ),
        },
    )
  }
  async function leave(reload = false) {
    const previous = active.current
    const id = ++request.current
    try {
      await previous?.flush()
    } catch (error) {
      if (!reload) {
        setNotice("Could not update Steam. " + String(error))
        return false
      }
    }
    if (id !== request.current) return false
    previous?.dispose()
    active.current = undefined
    setSession(undefined)
    setNotice(undefined)
    return true
  }
  async function read(appId: number, snapshot: LibrarySnapshot) {
    if (!(await leave(true))) return
    const id = request.current
    setSelectedId(appId)
    setOperation("read")
    const app = snapshot.games.find((item) => item.appId === appId)!
    const { activeUser, canWrite } = snapshot
    try {
      const current = activeUser
        ? await readOptions(appId, activeUser)
        : app.launchOptions
      if (id !== request.current) return
      const runner = snapshot.usesRunner ? await readRunner() : undefined
      if (id !== request.current) return
      const updateRunner = (runner: RunnerSnapshot) =>
        setLibrary((prev) => prev && { ...prev, runner })
      if (runner) updateRunner(runner)
      update(appId, current)
      const core = await openCore(
        activeUser,
        appId,
        current,
        canWrite && !!activeUser,
        {
          updateRunner,
          updated: (value) => update(appId, value),
          synced: () => setNotice(undefined),
          notify: ({ tone, title, body }: Notification) => {
            if (tone === "error")
              setNotice([title, body].filter(Boolean).join(". "))
          },
        },
        runner,
      )
      if (id !== request.current) {
        core.dispose()
        return
      }
      active.current = core
      setSession(core)
    } catch (error) {
      if (id === request.current)
        setNotice("Could not reload launch options. " + String(error))
    } finally {
      if (id === request.current) setOperation("idle")
    }
  }
  async function refresh(
    preferredId?: number,
    mode: "refresh" | "background" = "refresh",
  ) {
    if (active.current && !(await leave())) return
    const id = ++request.current
    setOperation(mode)
    setLibraryError(undefined)
    try {
      const snapshot = await getLibrary()
      if (id !== request.current) return
      setLibrary(snapshot)
      const next = snapshot.games.find((item) => item.appId === preferredId)
      if (next) void read(next.appId, snapshot)
      else {
        setSelectedId(undefined)
        setOperation("idle")
      }
    } catch (error) {
      if (id !== request.current) return
      setLibraryError(String(error))
      setOperation("idle")
    }
  }
  useEffect(() => {
    void refresh()
    return () => {
      request.current++
      active.current?.dispose()
    }
  }, [])
  useEffect(() => {
    if (selectedId !== undefined || operation !== "idle") return
    let refreshing = false
    const onFocus = async () => {
      if (refreshing) return
      refreshing = true
      try {
        await refresh(undefined, "background")
      } finally {
        refreshing = false
      }
    }
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [selectedId, operation])
  return {
    library,
    game,
    notice,
    libraryError,
    editable,
    locked,
    loading: operation === "refresh" || operation === "read",
    session,
    showRedists,
    setShowRedists,
    refresh: () => {
      if (!locked) void refresh(selectedId)
    },
    reload: () => {
      if (!locked && game && library) void read(game.appId, library)
    },
    select: (appId: number) => {
      if (library && !locked && appId !== selectedId) void read(appId, library)
    },
    back: async (after?: () => void) => {
      if (locked || !(await leave())) return
      setSelectedId(undefined)
      setOperation("idle")
      after?.()
    },
    beforeWindowClose,
    flush: () => active.current?.flush(),
  }
}
export type LibraryState = ReturnType<typeof useLibrary>
