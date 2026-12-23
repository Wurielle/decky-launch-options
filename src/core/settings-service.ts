import {
  isCancelledError,
  QueryClient,
  timeoutManager,
} from "@tanstack/query-core"
import { Store } from "@tanstack/store"
import { isEqual } from "es-toolkit"
import { produce } from "immer"
import type {
  OriginalLaunchOptionsBackup,
  PlatformAdapter,
} from "./adapters/index.ts"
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
  let writing = false
  let reconciling = false
  type Observations = Promise<StoredSettings | null | undefined>[]
  let observations: Observations | undefined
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
      const request = read()
      // On platforms without a watcher the timeout check or a subsequent
      // refresh may be the only observation of a displaced restore.
      if (reconciling) observations?.push(request.catch(() => undefined))
      const raw = await request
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

  // Only a completed platform read can advance the revision. A host writing
  // an unrelated object into the shared cache cannot authorize a replay.
  function concurrentRefresh() {
    const cached = persisted()
    if (!cached || cached === confirmed?.settings) return
    const accepted = reads.get(cached)
    return accepted?.revision === watchRevision ? accepted : undefined
  }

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
  async function write(settings: Settings, onLate?: () => Promise<void>) {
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
        // Keep watching until the host actually settles. An observed restore
        // can still be displaced after we have reported the timeout.
        reconciling = true
        const reload = async () => {
          await lastSave.catch(() => undefined)
          observations = undefined
          try {
            if (!disposed) await onLate?.()
          } finally {
            reconciling = false
            if (!disposed) await load()
          }
        }
        void request.then(reload, reload).catch(() => undefined)
      }
      throw error
    }
  }

  // A watcher can see a restore after the last preflight but before the host
  // commits our write. Capture it immediately so it can be recovered.
  async function checkForRestore(
    current: Snapshot,
    next: Settings,
    changes: Observations,
  ) {
    if (!changes.length || disposed) return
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
      // Only repair a restore that our own exact write displaced.
      if (actual.revision !== watchRevision)
        return conflict(await readCurrent())
      await write(restored.settings)
      return conflict({ raw: restored.settings, settings: restored.settings })
    }
  }

  async function persist(base: Settings, next: Settings) {
    if (writing || reconciling)
      throw new Error("Previous settings write is still pending")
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

    const changes: Observations = []
    observations = changes
    let committedError: CommittedSaveError | undefined
    try {
      await queryClient
        .getMutationCache()
        .build(queryClient, {
          networkMode: "always",
          retry: false,
          mutationFn: (settings: Settings) => {
            if (watchRevision !== current.revision || concurrentRefresh())
              throw new Error(
                "Settings changed externally. Please retry your edit.",
              )
            return write(settings, () =>
              checkForRestore(current, next, changes),
            )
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
      if (!reconciling) observations = undefined
    }
    if (!reconciling) await checkForRestore(current, next, changes)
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
          // A refresh started before the first edit may have filled the cache
          // while the editor was still on the previous library. Never replay
          // a failed edit's successors against that unrelated cache entry.
          const refreshed = failed && concurrentRefresh()
          if (refreshed) {
            generation++
            confirmed = refreshed
          } else if (failed && persisted() !== confirmed?.settings)
            refreshAfterSave = true
          if (!disposed && (failed || !pending.length)) {
            const visible = pending.reduce(
              (base, replay) => replay(base),
              confirmed?.settings ?? base,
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

  const backupsQuery = (profileKey: string) => ({
    queryKey: backupsKey(profileKey),
    networkMode: "always" as const,
    retry: false,
    queryFn: () => bounded(platform.listBackups(profileKey), "Reading backups"),
  })

  async function refreshBackups(profileKey: string) {
    const query = backupsQuery(profileKey)
    // Replace even a pending first read. Reverting on cancellation would
    // publish cached rows as a successful read to both observers and callers.
    void queryClient.cancelQueries(
      { queryKey: query.queryKey, exact: true },
      { silent: true, revert: false },
    )
    // Several quick mutations can supersede even the replacement read.
    // Join the latest fetch without cancelling it again.
    for (;;) {
      try {
        return await queryClient.fetchQuery({ ...query, staleTime: 0 })
      } catch (error) {
        if (!isCancelledError(error) || !error.silent || disposed) throw error
      }
    }
  }

  async function verifyDeletion(profileKey: string, backupId?: string) {
    // Decky's Python RPC logs unlink failures and resolves anyway. Fetch even
    // for closed lists and discard deleted rows before they can be reopened.
    // Python also returns [] on list errors, so only visible failures can
    // be detected until the backend exposes an explicit deletion result.
    const filter = { queryKey: backupsKey(profileKey), exact: true }
    const deleted = (item: OriginalLaunchOptionsBackup) =>
      backupId === undefined || item.id === backupId
    // Retire the affected actions immediately while checking the result.
    // A failed unlink will put the row back on the next completed read.
    queryClient.setQueryData<OriginalLaunchOptionsBackup[]>(
      filter.queryKey,
      (rows) => rows?.filter((item) => !deleted(item)),
    )
    const remaining = await refreshBackups(profileKey)
    if (remaining.some(deleted))
      throw new Error("Could not delete all requested backups.")
    if (!queryClient.getQueryCache().find(filter)?.getObserversCount())
      await queryClient.invalidateQueries({ ...filter, refetchType: "none" })
  }

  async function removeBackups(
    request: Promise<void>,
    profileKey: string,
    backupId?: string,
  ) {
    // A timeout ends the caller's wait, not the underlying delete. Keep its
    // verification attached so a late success also updates the open list.
    await Promise.all([
      bounded(
        request,
        backupId === undefined ? "Deleting backups" : "Deleting backup",
      ),
      request.then(() => verifyDeletion(profileKey, backupId)),
    ])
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
      const filter = { queryKey: backupsKey(profileKey), exact: true }
      const cached = queryClient.getQueryCache().find(filter)
      if (
        cached?.getObserversCount() ||
        cached?.state.fetchStatus === "fetching"
      )
        await refreshBackups(profileKey)
      else await queryClient.invalidateQueries(filter)
    },
    async deleteBackup(profileKey: string, backupId: string) {
      await removeBackups(
        platform.deleteBackup(profileKey, backupId),
        profileKey,
        backupId,
      )
    },
    async deleteAllBackups(profileKey: string) {
      await removeBackups(platform.deleteAllBackups(profileKey), profileKey)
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
