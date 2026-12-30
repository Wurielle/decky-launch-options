import { readRunner, type RunnerSnapshot } from "./runner"
import { useEffect, useRef, useState } from "react"
import {
  openCatalog,
  openCore,
  type Catalog,
  type DesktopCore,
} from "./desktop-core"
import { getLibrary, readOptions, type LibrarySnapshot } from "./steam"
import { useToast } from "./toast"
import type { Notification } from "launch-options-core/adapters"

export type Manager = "launchOptions" | "environmentVariableMerges"
export type Destination = number | Manager | "recipeStore" | "recipeStores"
export function useLibrary() {
  const { toast, notify } = useToast()
  const [library, setLibrary] = useState<LibrarySnapshot>()
  const [showRedists, setShowRedists] = useState(false)
  const [selectedId, setSelectedId] = useState<Destination>()
  const manager = typeof selectedId === "string" ? selectedId : undefined
  const [operation, setOperation] = useState<
    "refresh" | "background" | "read" | "idle"
  >("refresh")
  const [notice, setNotice] = useState<string>()
  const [libraryError, setLibraryError] = useState<string>()
  const [currentSession, setSession] = useState<DesktopCore | Catalog>()
  const session =
    currentSession && "appId" in currentSession ? currentSession : undefined
  const catalog = manager ? currentSession : undefined
  const active = useRef<DesktopCore | Catalog>()
  const request = useRef(0)
  const game = library?.games.find((item) => item.appId === selectedId)
  const locked = operation === "refresh" || operation === "background"
  const editable = !!(
    currentSession &&
    library?.canWrite &&
    library.activeUser &&
    !game?.readOnlyReason &&
    !libraryError &&
    operation === "idle"
  )

  function update(activeUser: number, appId: number, launchOptions: string) {
    setLibrary((prev) =>
      prev?.activeUser === activeUser
        ? {
            ...prev,
            games: prev.games.map((item) =>
              item.appId === appId ? { ...item, launchOptions } : item,
            ),
          }
        : prev,
    )
  }
  async function leave(reload = false) {
    const previous = active.current
    const id = ++request.current
    try {
      await previous?.flush()
    } catch (error) {
      if (!reload) {
        setNotice(
          (manager
            ? "Could not save changes. "
            : "Could not update launch options. ") + String(error),
        )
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
  async function read(
    target: Destination,
    snapshot: LibrarySnapshot | undefined,
    reload = false,
  ) {
    const store = target === "recipeStore" || target === "recipeStores"
    if (!snapshot && !store) return
    if (!(await leave(reload))) return
    const id = request.current
    setSelectedId(target)
    // Public recipes remain browsable even if no settings can be edited.
    if (
      !snapshot ||
      (store && (libraryError || !snapshot.activeUser || !snapshot.canWrite))
    ) {
      setOperation("idle")
      return
    }
    setOperation("read")
    const { activeUser, canWrite } = snapshot
    const app = snapshot.games.find((app) => app.appId === target)
    const writable = canWrite && !!activeUser && !app?.readOnlyReason
    const events = {
      updateRunner: (runner: RunnerSnapshot) =>
        setLibrary((prev) =>
          prev?.activeUser === activeUser ? { ...prev, runner } : prev,
        ),
      synced: () => setNotice(undefined),
      notify: (message: Notification) => {
        if (message.tone === "error" && message.title !== "Copy failed")
          setNotice([message.title, message.body].filter(Boolean).join(". "))
        else notify(message)
      },
    }
    try {
      let current = ""
      if (typeof target === "number")
        current =
          activeUser && (!app?.shortcutId || canWrite)
            ? await readOptions(target, activeUser, app?.shortcutId)
            : app!.launchOptions
      if (id !== request.current) return
      const runner = snapshot.usesRunner
        ? await readRunner(activeUser)
        : undefined
      if (id !== request.current) return
      if (runner) events.updateRunner(runner)
      let core: DesktopCore | Catalog
      if (typeof target === "number") {
        update(activeUser, target, current)
        core = await openCore(
          activeUser,
          target,
          current,
          writable,
          { ...events, updated: (value) => update(activeUser, target, value) },
          runner,
          app?.shortcutId,
        )
      } else {
        core = await openCatalog(activeUser, writable, events, runner)
      }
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
    notify,
    toast,
    library,
    manager,
    catalog,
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
      if (!locked && !manager) void refresh(game?.appId)
    },
    reload: () => {
      if (!locked && selectedId !== undefined && library)
        void read(selectedId, library, true)
    },
    select: (target: Destination) => {
      if (!locked && target !== selectedId) void read(target, library)
    },
    back: async (after?: () => void) => {
      if (locked || !(await leave())) return
      setSelectedId(undefined)
      setOperation("idle")
      after?.()
    },
    flush: () => active.current?.flush(),
  }
}
export type LibraryState = ReturnType<typeof useLibrary>
