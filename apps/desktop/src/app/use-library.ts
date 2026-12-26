import { useEffect, useRef, useState } from "react"
import {
  getLibrary,
  readOptions,
  saveOptions,
  type LibrarySnapshot,
} from "./steam"

type Operation = "refresh" | "read" | "save" | "idle"
type Notice = { status: "success" | "error"; message: string }
type PendingDiscard = { action: () => void; exit?: boolean }

export function useLibrary() {
  const [library, setLibrary] = useState<LibrarySnapshot>()
  const [selectedId, setSelectedId] = useState<number>()
  const [draft, setDraft] = useState<string>()
  const [operation, setOperation] = useState<Operation>("refresh")
  const [notice, setNotice] = useState<Notice>()
  const [libraryError, setLibraryError] = useState<string>()
  const [readFailed, setReadFailed] = useState(false)
  const [pendingDiscard, setPendingDiscard] = useState<PendingDiscard>()
  const request = useRef(0)

  const game = library?.games.find((item) => item.appId === selectedId)
  const value = draft ?? game?.launchOptions ?? ""
  const dirty = Boolean(game && value !== game.launchOptions)
  const locked = operation === "refresh" || operation === "save"
  const editable = Boolean(
    library?.canWrite &&
    library.activeUser &&
    !libraryError &&
    !readFailed &&
    operation === "idle",
  )

  function confirmDiscard(action: () => void) {
    if (locked) return
    if (dirty) setPendingDiscard({ action })
    else action()
  }

  function updateOptions(appId: number, launchOptions: string) {
    setLibrary(
      (previous) =>
        previous && {
          ...previous,
          games: previous.games.map((item) =>
            item.appId === appId ? { ...item, launchOptions } : item,
          ),
        },
    )
    setDraft(undefined)
  }

  async function read(appId: number, activeUser: number) {
    // A second selection or a library refresh can supersede an in-flight read.
    const id = ++request.current
    setNotice(undefined)
    setReadFailed(false)
    if (selectedId !== appId) setDraft(undefined)
    setSelectedId(appId)
    if (!activeUser) {
      setOperation("idle")
      return
    }
    setOperation("read")
    try {
      const current = await readOptions(appId, activeUser)
      if (id === request.current) updateOptions(appId, current)
    } catch (error) {
      if (id !== request.current) return
      setReadFailed(true)
      setNotice({
        status: "error",
        message: `Could not reload launch options. ${error}`,
      })
    } finally {
      if (id === request.current) setOperation("idle")
    }
  }

  async function refresh(preferredId?: number) {
    const id = ++request.current
    setOperation("refresh")
    setLibraryError(undefined)
    setNotice(undefined)
    try {
      const snapshot = await getLibrary()
      if (id !== request.current) return
      setLibrary(snapshot)
      setDraft(undefined)
      const next =
        snapshot.games.find((item) => item.appId === preferredId) ??
        snapshot.games.find((item) => !item.isRedist)
      if (next) void read(next.appId, snapshot.activeUser)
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
    }
  }, [])

  async function save() {
    if (!editable || !dirty || !game || !library || pendingDiscard) return
    setOperation("save")
    setNotice(undefined)
    try {
      const result = await saveOptions(
        game.appId,
        library.activeUser,
        value,
        game.launchOptions,
      )
      if (result.appId !== game.appId || result.savedValue !== value) {
        throw new Error(
          "Steam returned a different value. Reload to check the saved options.",
        )
      }
      updateOptions(result.appId, result.savedValue)
      setNotice({
        status: "success",
        message: `${result.message} Verified by reading back the saved value.`,
      })
    } catch (error) {
      setNotice({ status: "error", message: `Save failed. ${error}` })
    } finally {
      setOperation("idle")
    }
  }

  return {
    library,
    libraryError,
    game,
    value,
    operation,
    notice,
    dirty,
    editable,
    locked,
    refresh: () => confirmDiscard(() => void refresh(selectedId)),
    select: (appId: number) => {
      if (library && appId !== selectedId)
        confirmDiscard(() => void read(appId, library.activeUser))
    },
    reload: () => {
      if (game && library)
        confirmDiscard(() => void read(game.appId, library.activeUser))
    },
    edit: (text: string) => {
      if (!editable) return
      setDraft(text)
      setNotice(undefined)
    },
    save,
    pendingDiscard,
    confirmExit: (action: () => void) =>
      setPendingDiscard((pending) => pending ?? { action, exit: true }),
    cancelDiscard: () => setPendingDiscard(undefined),
  }
}

export type LibraryState = ReturnType<typeof useLibrary>
