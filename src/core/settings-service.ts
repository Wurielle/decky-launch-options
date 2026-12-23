import { QueryClient, timeoutManager } from "@tanstack/query-core"
import { Store } from "@tanstack/store"
import { isEqual } from "es-toolkit"
import { produce } from "immer"
import type { PlatformAdapter } from "./adapters/index.ts"
import type { Settings, StoredSettings } from "./shared.ts"
import { createEnvironmentVariableMergeActions } from "./settings/environment-variable-merge-actions.ts"
import { createLaunchOptionActions } from "./settings/launch-option-actions.ts"
import { createProfileActions } from "./settings/profile-actions.ts"
import type { SetSettings } from "./settings/types.ts"
import { normalizeSettings } from "./utils/settings.ts"

const settingsKey = ["settings"] as const
const backupsKey = (profileKey: string) => [
  "original-launch-options-backups",
  profileKey,
]

async function bounded<T>(request: Promise<T>, operation: string): Promise<T> {
  let timer: ReturnType<typeof timeoutManager.setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = timeoutManager.setTimeout(
      () => reject(new Error(`${operation} timed out`)),
      5000,
    )
  })
  try {
    return await Promise.race([request, deadline])
  } finally {
    timeoutManager.clearTimeout(timer)
  }
}

type Snapshot = { raw: StoredSettings | null; settings: Settings }
type ReadSnapshot = Snapshot & { revision: number }

class CommittedSaveError extends Error {
  readonly settings: Settings

  constructor(error: unknown, settings: Settings) {
    super(
      `Settings written but durability could not be confirmed: ${error instanceof Error ? error.message : String(error)}`,
    )
    this.settings = settings
  }
}

export function createSettingsService(
  platform: PlatformAdapter,
  queryClient = new QueryClient(),
) {
  // A shared QueryClient can also receive setQueryData from the host. Keep
  // the exact raw file and its normalized result together, independently of it.
  let confirmed: Snapshot | undefined
  const reads = new WeakMap<Settings, ReadSnapshot>()
  let generation = 0
  let watchRevision = 0
  let refreshAfterSave = false
  function snapshot(raw: StoredSettings | null): Snapshot {
    // Keep generated IDs stable for unchanged legacy merge rules.
    if (confirmed && isEqual(raw, confirmed.raw))
      return { raw, settings: confirmed.settings }
    return { raw, settings: normalizeSettings(raw) }
  }

  async function read() {
    return bounded(platform.loadSettings(), "Reading settings")
  }
  async function readCurrent() {
    // Invalidating a pending first fetch reuses that fetch in TanStack.
    // Retry if the watcher saw a change since this request started.
    // Repeated changes must not hold the public API queue indefinitely.
    for (let attempt = 0; attempt < 3; attempt++) {
      const revision = watchRevision
      const raw = await read()
      if (revision === watchRevision) return { ...snapshot(raw), revision }
    }
    throw new Error("Settings are changing externally. Please try again.")
  }

  const settingsQuery = {
    queryKey: settingsKey,
    networkMode: "always" as const,
    retry: false,
    structuralSharing: false,
    queryFn: async () => {
      const fetched = await readCurrent()
      reads.set(fetched.settings, fetched)
      return fetched.settings
    },
    staleTime: 0,
    // Dismount needs the last persisted originals even with no mounted views.
    gcTime: Infinity,
  }
  const persisted = () => queryClient.getQueryData<Settings>(settingsKey)
  const store = new Store<Settings>(persisted() ?? normalizeSettings())
  const saveError = new Store<Error | null>(null)
  let disposed = false
  const pending: Array<(base: Settings) => Settings> = []
  let lastSave: Promise<Settings | void> = Promise.resolve()

  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type !== "updated" ||
      event.action.type !== "success" ||
      event.query.queryKey.length !== 1 ||
      event.query.queryKey[0] !== settingsKey[0] ||
      pending.length
    )
      return
    const saved = persisted()
    if (!saved) return
    // Publish only after successful normalization and cache acceptance, in
    // the same synchronous step that makes this snapshot editable.
    if (!event.action.manual) {
      const accepted = reads.get(saved)
      if (!accepted || accepted.revision !== watchRevision) return
      confirmed = accepted
    }
    store.setState(() => saved)
  })

  // Consumers outside the editor (including the public API) need the data
  // the launcher can actually read, even while the UI shows pending edits.
  async function load() {
    const saved = confirmed?.settings
    if (pending.length && saved) return saved
    // A watcher can run between queryFn resolving and the cache accepting it.
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await queryClient.fetchQuery(settingsQuery)
      const read = reads.get(result)
      if (
        disposed ||
        pending.length ||
        !read ||
        read.revision === watchRevision
      )
        return result
    }
    throw new Error("Settings are changing externally. Please try again.")
  }

  function assertActive() {
    if (disposed) throw new Error("Settings service has been disposed")
  }

  async function publish(value: Snapshot) {
    await queryClient.cancelQueries({ queryKey: settingsKey, exact: true })
    confirmed = value
    queryClient.setQueryData(settingsKey, value.settings)
  }

  async function conflict(current: Snapshot): Promise<never> {
    generation++
    await publish(current)
    throw new Error("Settings changed externally. Please retry your edit.")
  }

  // The backend has no compare-and-swap or cancellation API. Never start a
  // second whole-file write while a timed-out request could still land.
  let writing = false
  async function write(settings: Settings) {
    assertActive()
    if (writing) throw new Error("Previous settings write is still pending")
    const request = platform.saveSettings(settings).finally(() => {
      writing = false
    })
    writing = true
    try {
      await bounded(request, "Saving settings")
    } catch (error) {
      if (writing) {
        // On late settlement, refetch the file. The timed-out snapshot may
        // have landed, failed, or already been superseded by a restore.
        const reload = async () => {
          await lastSave.catch(() => undefined)
          if (!disposed) await load()
        }
        void request.then(reload, reload).catch(() => undefined)
      }
      throw error
    }
  }

  // A watcher can see a restore after the last preflight but before the host
  // commits our write. Capture it immediately so it can be recovered.
  let observations: Promise<StoredSettings | null | undefined>[] | undefined

  async function persist(base: Settings, next: Settings) {
    if (writing) throw new Error("Previous settings write is still pending")
    const current = await readCurrent()
    assertActive()
    if (current.revision !== watchRevision) return conflict(await readCurrent())
    // snapshot() reuses the normalized object only for an identical raw
    // file. For a manually populated cache, compare the actual data instead.
    const matches =
      base === confirmed?.settings
        ? current.settings === base
        : isEqual(current.settings, base)
    if (!matches) return conflict(current)
    if (next === base) return next

    const changes: NonNullable<typeof observations> = []
    observations = changes
    let committedError: CommittedSaveError | undefined
    try {
      await queryClient
        .getMutationCache()
        .build(queryClient, {
          networkMode: "always",
          retry: false,
          mutationFn: (settings: Settings) => {
            if (watchRevision !== current.revision)
              throw new Error(
                "Settings changed externally. Please retry your edit.",
              )
            return write(settings)
          },
        })
        .execute(next)
    } catch (error) {
      // main.py can raise on directory fsync *after* os.replace. Reconcile
      // from disk before replaying later edits or telling an API caller.
      if (disposed) throw error
      const actual = await readCurrent().catch(() => undefined)
      if (!actual) throw error
      if (!isEqual(actual.raw, next)) {
        if (!isEqual(actual.raw, current.raw)) return conflict(actual)
        throw error
      }
      committedError = new CommittedSaveError(error, next)
    } finally {
      observations = undefined
    }
    if (changes.length && !disposed) {
      let restored: Snapshot | undefined
      for (const raw of await Promise.all(changes)) {
        if (
          raw !== undefined &&
          !isEqual(raw, next) &&
          !isEqual(raw, current.raw)
        )
          restored = snapshot(raw)
      }
      const actual = await readCurrent()
      if (!isEqual(actual.raw, next)) return conflict(actual)
      if (restored) {
        // Only repair a restore that our own exact write displaced. There is
        // still an unavoidable gap between separate host read and write RPCs.
        await write(restored.settings)
        return conflict({ raw: restored.settings, settings: restored.settings })
      }
    }
    await publish({ raw: next, settings: next })
    if (committedError) throw committedError
    return next
  }

  // Cache each optimistic result so normal saves never run a recipe twice.
  // If a predecessor fails, replay just the remaining edits in order.
  async function update(recipe: Parameters<SetSettings>[0]): Promise<Settings> {
    assertActive()
    if (!persisted()) throw new Error("Settings have not loaded")
    let base = store.state
    let next = produce(base, recipe)
    if (next === base && !pending.length && base === confirmed?.settings)
      return next
    const editGeneration = generation
    const previousError = saveError.state
    let replayError: unknown
    pending.push((replayedBase) => {
      if (editGeneration !== generation) return replayedBase
      base = replayedBase
      try {
        next = produce(base, recipe)
        replayError = undefined
      } catch (error) {
        // Reject this edit on its own turn without dropping independent edits.
        replayError = error
        next = base
      }
      return next
    })

    const save = lastSave
      .catch(() => undefined)
      .then(async () => {
        let failed = false
        try {
          assertActive()
          if (editGeneration !== generation)
            throw new Error(
              "Settings changed externally. Please retry your edit.",
            )
          if (replayError) throw replayError
          await persist(base, next)
          if (saveError.state === previousError) saveError.setState(() => null)
          return next
        } catch (error) {
          failed = true
          saveError.setState(() =>
            error instanceof Error ? error : new Error(String(error)),
          )
          throw error
        } finally {
          pending.shift()
          const saved = persisted()
          if (saved && !disposed && (failed || !pending.length)) {
            const visible = pending.reduce(
              (base, replay) => replay(base),
              saved,
            )
            store.setState(() => visible)
          }
          if (!pending.length && refreshAfterSave && !disposed) {
            refreshAfterSave = false
            void load().catch(() => undefined)
          }
        }
      })
    lastSave = save
    store.setState(() => next)
    return save
  }

  const setSettings: SetSettings = (recipe) => {
    if (persisted()) void update(recipe).catch(() => undefined)
  }
  const actions = {
    ...createLaunchOptionActions(setSettings),
    ...createEnvironmentVariableMergeActions(setSettings),
    ...createProfileActions(() => store.state, setSettings),
  }

  const stopWatching = platform.subscribeExternalChanges?.(() => {
    watchRevision++
    observations?.push(read().catch(() => undefined))
    void queryClient.invalidateQueries({
      queryKey: settingsKey,
      exact: true,
      refetchType: "none",
    })
    if (pending.length) refreshAfterSave = true
    else void load().catch(() => undefined)
  })

  async function invalidateBackups(profileKey: string) {
    const filter = { queryKey: backupsKey(profileKey) }
    // Invalidation alone reuses a pending first fetch, even after deletion.
    await queryClient.cancelQueries(filter)
    await queryClient.invalidateQueries(filter)
  }

  const backupsQuery = (profileKey: string) => ({
    queryKey: backupsKey(profileKey),
    networkMode: "always" as const,
    retry: false,
    queryFn: () => bounded(platform.listBackups(profileKey), "Reading backups"),
  })

  async function verifyDeletion(profileKey: string, backupId?: string) {
    // Decky's Python RPC logs unlink failures and resolves anyway. Fetch even
    // for closed lists and discard deleted rows before they can be reopened.
    // Python also returns [] on list errors, so only visible failures can
    // be detected until the backend exposes an explicit deletion result.
    const query = backupsQuery(profileKey)
    const filter = { queryKey: query.queryKey, exact: true }
    await queryClient.cancelQueries(filter)
    const remaining = await queryClient.fetchQuery({ ...query, staleTime: 0 })
    if (
      remaining.some((item) => backupId === undefined || item.id === backupId)
    )
      throw new Error("Could not delete all requested backups.")
    if (!queryClient.getQueryCache().find(filter)?.getObserversCount())
      await queryClient.invalidateQueries({ ...filter, refetchType: "none" })
  }

  return {
    queryClient,
    settingsQuery,
    store,
    saveError,
    actions,
    load,
    update,
    committedSettings: (error: unknown) =>
      error instanceof CommittedSaveError ? error.settings : undefined,
    persisted,
    flush: () => lastSave,
    backupsQuery,
    async saveBackup(profileKey: string, command: string) {
      await platform.saveBackup(profileKey, command)
      await invalidateBackups(profileKey)
    },
    async deleteBackup(profileKey: string, backupId: string) {
      await bounded(
        platform.deleteBackup(profileKey, backupId),
        "Deleting backup",
      )
      await verifyDeletion(profileKey, backupId)
    },
    async deleteAllBackups(profileKey: string) {
      await bounded(platform.deleteAllBackups(profileKey), "Deleting backups")
      await verifyDeletion(profileKey)
    },
    dispose() {
      if (disposed) return
      disposed = true
      stopWatching?.()
      unsubscribe()
    },
  }
}

export type SettingsService = ReturnType<typeof createSettingsService>
