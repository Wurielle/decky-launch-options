import { isTauri } from "@tauri-apps/api/core"
import { TauriEvent } from "@tauri-apps/api/event"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { readRunner, runnerLibrary, type RunnerSnapshot } from "./runner"
import { useEffect, useRef, useState } from "react"
import {
  launcherEnabled,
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

function applyError(error: unknown) {
  return (
    "Failed to apply DLO command. " +
    (error instanceof Error ? error.message : String(error))
  )
}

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
  const opening = useRef<Promise<void>>()
  const launch = useRef(0)
  const preparingRun = useRef<ReturnType<DesktopCore["ensureLauncher"]>>()
  const latestLibrary = useRef<LibrarySnapshot>()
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
    // Cancel a list Run before its next write. If a checked setter already
    // started, read the destination only after it has settled.
    if (preparingRun.current) {
      await preparingRun.current.catch(() => {})
      if (id !== request.current) return false
    }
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
  function open(target: Destination, reload = false) {
    const pending = read(target, library, reload)
    opening.current = pending
    void pending.finally(() => {
      if (opening.current === pending) opening.current = undefined
    })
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
    if (typeof target === "number" && !app) {
      setSelectedId(undefined)
      setOperation("idle")
      return
    }
    const writable =
      canWrite && !!activeUser && !app?.readOnlyReason && !libraryError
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
            ? await readOptions(target, activeUser, writable, app?.shortcutId)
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
      if ("ensureLauncher" in core) {
        const valid = () => id === request.current && active.current === core
        void core.ensureLauncher(valid).catch((error) => {
          if (valid() && core.automaticEnabled())
            setNotice({ message: applyError(error) })
        })
      }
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
        latestLibrary.current = next
        setLibrary(next)
        setLibraryError(undefined)
      } catch (error) {
        if (id !== request.current) return
        latestLibrary.current = undefined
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
  // A list Run has no editor. Give just this target a short-lived session
  // with the same fresh account snapshot, backups and conditional writes.
  async function prepareListRun(
    app: InstalledGame,
    activeUser: number,
    valid: () => boolean,
  ) {
    const { appId, shortcutId } = app
    const runner = await readRunner(activeUser)
    if (!valid()) return false
    if (
      (shortcutId && runner.windowsCommand) ||
      runnerLibrary(runner, activeUser).settings.profiles[appId]
        ?.disableAutoManageLaunchOptions
    )
      return false
    const value = await readOptions(appId, activeUser, true, shortcutId)
    if (!valid()) return false
    const core = await openCore(
      activeUser,
      appId,
      value,
      true,
      {
        updated: (next) => update(activeUser, appId, next),
        updateRunner: (runner) =>
          setLibrary((prev) =>
            prev?.activeUser === activeUser ? { ...prev, runner } : prev,
          ),
        synced: () => {},
        notify,
      },
      runner,
      shortcutId,
    )
    try {
      return await core.ensureLauncher(valid)
    } finally {
      core.dispose()
    }
  }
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
      if (
        !library ||
        opening.current ||
        preparingRun.current ||
        libraryError ||
        (game &&
          (game.appId !== app.appId || !session || active.current !== session))
      )
        return
      const id = request.current
      const attempt = ++launch.current
      const current = () =>
        id === request.current &&
        account.current === library.activeUser &&
        (!game || active.current === session)
      let managed = false
      let drainingEdits = false
      try {
        if (game && session) {
          const visit = session.preparing
          if (visit) await visit
          // A local edit may replace either the visit or Run's own Apply.
          // Drain that edit before checking the live field again.
          let result
          do {
            drainingEdits = true
            await session.flush()
            if (!current() || attempt !== launch.current) return
            drainingEdits = false
            result = await session.ensureLauncher(current, true)
          } while (result === "superseded")
          managed = result
          drainingEdits = true
          await session.flush()
        } else if (
          library.usesRunner &&
          library.canWrite &&
          !app.readOnlyReason &&
          !(app.shortcutId && library.runner?.windowsCommand) &&
          launcherEnabled(library.activeUser, app.shortcutId)
        ) {
          const valid = () =>
            current() &&
            !!latestLibrary.current?.canWrite &&
            latestLibrary.current.games.some(
              (item) =>
                item.appId === app.appId &&
                item.shortcutId === app.shortcutId &&
                !item.readOnlyReason,
            )
          preparingRun.current = prepareListRun(app, library.activeUser, valid)
          try {
            const result = await preparingRun.current
            if (result === "superseded") return
            managed = result
          } finally {
            preparingRun.current = undefined
          }
          if (!valid()) return
        }
      } catch (error) {
        if (!current()) return
        if (!game) throw applyError(error)
        // A failed edit already reports the save error and keeps its draft.
        if (!drainingEdits) setNotice({ message: applyError(error) })
        return
      }
      try {
        if (!current() || attempt !== launch.current) return
        await runApp(app, library.activeUser, managed)
      } catch (error) {
        if (current()) throw error
        return
      }
      if (!current()) return
      lastRun.current = { app, retryAt: Date.now() + 3000 }
      refreshList.current?.()
    },
    reload: () => {
      if (!locked && selectedId !== undefined && library) open(selectedId, true)
    },
    select: (target: Destination) => {
      if (!locked && target !== selectedId) open(target)
    },
    back: async (after?: () => void) => {
      if (locked || !(await leave())) return
      setSelectedId(undefined)
      setOperation("idle")
      after?.()
    },
    async flush() {
      // Close and install must cover an entry still reading its profile as
      // well as the verified writes it starts. Never launch after closing.
      launch.current++
      if (opening.current) await opening.current
      if (preparingRun.current) await preparingRun.current
      const core = active.current
      if (core && "preparing" in core && core.preparing) await core.preparing
      await core?.flush()
    },
  }
}
export type LibraryState = ReturnType<typeof useLibrary>
