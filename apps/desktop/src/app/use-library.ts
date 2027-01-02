import { isTauri } from "@tauri-apps/api/core"
import { TauriEvent } from "@tauri-apps/api/event"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { readRunner, type RunnerSnapshot } from "./runner"
import { useEffect, useRef, useState } from "react"
import {
  openCatalog,
  openCore,
  type Catalog,
  type DesktopCore,
} from "./desktop-core"
import {
  getLibrary,
  readOptions,
  runApp,
  type InstalledGame,
  type LibrarySnapshot,
} from "./steam"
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
  const [operation, setOperation] = useState<"refresh" | "read" | "idle">(
    "refresh",
  )
  // Repeated failures need distinct notices even when the text is identical.
  const [notice, setNotice] = useState<{ message: string }>()
  const [libraryError, setLibraryError] = useState<string>()
  const [opened, setSession] = useState<{
    id: number
    core: DesktopCore | Catalog
  }>()
  const currentSession = opened?.core
  const session =
    currentSession && "appId" in currentSession ? currentSession : undefined
  const catalog = manager ? currentSession : undefined
  const active = useRef<DesktopCore | Catalog>()
  const request = useRef(0)
  const refreshList = useRef<() => void>()
  const account = useRef<number>()
  const lastRun = useRef<{ app: InstalledGame; retryAt: number }>()
  const game = library?.games.find((item) => item.appId === selectedId)
  const locked = operation === "refresh"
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
        setNotice({
          message:
            (manager
              ? "Could not save changes. "
              : "Could not update launch options. ") + String(error),
        })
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
          setNotice({
            message: [message.title, message.body].filter(Boolean).join(". "),
          })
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
      setSession({ id, core })
    } catch (error) {
      if (id === request.current)
        setNotice({
          message: "Could not reload launch options. " + String(error),
        })
    } finally {
      if (id === request.current) setOperation("idle")
    }
  }
  useEffect(() => {
    return () => {
      request.current++
      active.current?.dispose()
    }
  }, [])
  useEffect(() => {
    if (selectedId !== undefined) return
    // One scan at a time for this visit. leave() invalidates even a scan
    // that finishes before the next page has mounted.
    const id = request.current
    let pending: Promise<void> | undefined
    let retry: number | undefined
    let scheduled: typeof lastRun.current
    async function scan() {
      if (account.current === undefined) {
        setOperation("refresh")
        setLibraryError(undefined)
      }
      try {
        const next = await getLibrary()
        if (id !== request.current) return
        const app = lastRun.current?.app
        if (
          account.current !== next.activeUser ||
          (app &&
            next.games.find(
              (item) =>
                item.appId === app.appId && item.shortcutId === app.shortcutId,
            )?.lastPlayed !== app.lastPlayed)
        )
          lastRun.current = undefined
        account.current = next.activeUser
        setLibrary(next)
        setLibraryError(undefined)
      } catch (error) {
        if (id !== request.current) return
        setLibraryError(String(error))
      } finally {
        pending = undefined
        if (id === request.current) setOperation("idle")
      }
    }
    function refresh() {
      if (id !== request.current) return
      pending ??= scan()
      // Steam can acknowledge the URI before recording LastPlayed. Allow one
      // delayed scan, including when returning from the editor right away.
      const run = lastRun.current
      if (!run || run === scheduled) return
      scheduled = run
      window.clearTimeout(retry)
      const delay = run.retryAt - Date.now()
      if (delay <= 0) {
        lastRun.current = undefined
        return
      }
      retry = window.setTimeout(async () => {
        await pending
        if (id !== request.current || run !== lastRun.current) return
        lastRun.current = undefined
        refresh()
      }, delay)
    }
    function onVisible() {
      if (!document.hidden) refresh()
    }
    refreshList.current = refresh
    refresh()
    window.addEventListener("focus", refresh)
    document.addEventListener("visibilitychange", onVisible)
    let unlisten: (() => void) | undefined
    if (isTauri()) {
      void getCurrentWindow()
        .listen(TauriEvent.WINDOW_FOCUS, refresh)
        .then((stop) => {
          if (id === request.current) unlisten = stop
          else stop()
        })
        .catch(() => undefined) // DOM focus still works without native events.
    }
    return () => {
      refreshList.current = undefined
      window.clearTimeout(retry)
      window.removeEventListener("focus", refresh)
      document.removeEventListener("visibilitychange", onVisible)
      unlisten?.()
    }
  }, [selectedId])
  return {
    notify,
    toast,
    library,
    manager,
    catalog,
    sessionId: opened?.id,
    game,
    notice,
    libraryError,
    editable,
    locked,
    loading: operation !== "idle",
    session,
    showRedists,
    setShowRedists,
    refresh: () => refreshList.current?.(),
    run: async (app: InstalledGame) => {
      if (!library) return
      const id = request.current
      const current = () =>
        id === request.current && account.current === library.activeUser
      try {
        if (game) await active.current?.flush()
        if (!current()) return
        await runApp(app, library.activeUser)
      } catch (error) {
        if (current()) throw error
        return
      }
      if (!current()) return
      lastRun.current = { app, retryAt: Date.now() + 3000 }
      refreshList.current?.()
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
