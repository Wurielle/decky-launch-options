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
import { normalizeSettings, ownValue } from "./utils/settings.ts"

const settingsKey = ["settings"] as const
const backupsKey = (profileKey: string) => [
  "original-launch-options-backups",
  profileKey,
]

class OperationTimeout extends Error {}

const pendingWriteError = () =>
  new Error("Previous settings write is still pending. Settings are read-only.")

async function bounded<T>(request: Promise<T>, operation: string): Promise<T> {
  let timer: ReturnType<typeof timeoutManager.setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = timeoutManager.setTimeout(
      () => reject(new OperationTimeout(`${operation} timed out`)),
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
type Observations = {
  before: StoredSettings | null
  settings: Settings
  // Older bundles may have left an in-flight write without a raw snapshot.
  raw?: Settings
  latest?: Promise<StoredSettings | null | undefined>
}
type IssuedWrite = {
  changes: Observations
  revision: number
  depth: number
  failure?: Error
}

type BackupState = {
  deleting: Map<string, Set<{ id?: string }>>
  clearing: Map<string, Set<Promise<void>>>
  adding: Map<string, Set<Promise<void>>>
  owner?: {
    verifyDeletion(profileKey: string, backupId?: string): Promise<void>
    refreshAddition(profileKey: string): Promise<void>
  }
}

// Keep only the latest replacement, in request order. An orphaned host
// write can span arbitrarily many provisional reads and plugin reloads.
function recordObservation(changes: Observations, request: Promise<Snapshot>) {
  changes.latest = Promise.all([
    changes.latest,
    request.catch(() => undefined),
  ]).then(([previous, result]) => {
    // Failed normalization must never replace a usable recovery point.
    if (!result || isEqual(result.raw, changes.raw ?? changes.settings))
      return previous
    const { raw } = result
    // Returning to the original after a restore is itself a replacement.
    if (previous === undefined && isEqual(raw, changes.before)) return previous
    return raw
  })
}

// Decky shares this object across bundle reloads. Other hosts using one
// adapter instance get the same protection without a browser dependency.
export interface SettingsWriteFence {
  pending?: Promise<void>
  revision?: number
  recovery?: IssuedWrite
  backups?: BackupState
}

const fences = new WeakMap<PlatformAdapter, SettingsWriteFence>()

function observable<T>(initial: T, report?: (error: unknown) => void) {
  const store = new Store<T>(initial)
  const subscribe = store.subscribe
  // TanStack dispatches synchronously. A view throwing here must neither
  // interrupt the other listeners nor change an already queued save's result.
  store.subscribe = (listener) =>
    subscribe((change) => {
      try {
        listener(change)
      } catch (error) {
        report?.(error)
      }
    })
  return store
}

class CommittedSaveError extends Error {
  readonly settings: Settings

  constructor(error: unknown, settings: Settings) {
    super(
      `Settings written but durability could not be confirmed: ${error instanceof Error ? error.message : String(error)}`,
    )
    this.settings = settings
  }
}

export interface SettingsServiceOptions {
  fence?: SettingsWriteFence
  // A host starting before login must wait for its account before choosing a fence.
  bindFence?: () => Promise<SettingsWriteFence>
  onSubscriberError?: (error: unknown) => void
}

export function createSettingsService(
  platform: PlatformAdapter,
  queryClient = new QueryClient(),
  options: SettingsServiceOptions = {},
) {
  let fence: SettingsWriteFence = options.fence ?? fences.get(platform) ?? {}
  fences.set(platform, fence)
  const lateCommits = new WeakMap<Error, Promise<Settings | undefined>>()
  const lateWarnings = new WeakMap<Error, string>()
  // Only one host write can be unconfirmed. Keep its completion alive across
  // transient verification failures, until we know the outcome or dismount.
  let finishLateCommit: ((actual?: Snapshot) => void) | undefined
  // A shared QueryClient can also receive setQueryData from the host. Keep
  // the exact raw file and its normalized result together, independently of it.
  let confirmed: Snapshot | undefined
  const reads = new WeakMap<Settings, ReadSnapshot>()
  let generation = 0
  let watchRevision = 0
  let refreshAfterSave = false
  let writing = false
  let issued: IssuedWrite | undefined
  // Local to the owner that verified the preflight. Repairs may replace
  // "issued", but neither a repair nor a new bundle can establish this trust.
  let originalWrite:
    | {
        before: Settings["profiles"]
        submitted: Settings
        conflicts: Set<string>
      }
    | undefined
  let observations = fence.recovery?.changes
  let recovery: Promise<void> | undefined
  const readOnly = observable(
    !!(fence.pending || fence.recovery),
    options.onSubscriberError,
  )
  const isWritePending = () =>
    readOnly.state || !!issued?.depth || (!writing && !!fence.pending)

  function assertWritable() {
    assertActive()
    if (bindFence || isWritePending()) throw pendingWriteError()
  }

  // Compare against the complete file the host will expose after saving.
  // Keep opaque metadata out of the editor and the RPC payload.
  function prepareWrite(before: StoredSettings | null, settings: Settings) {
    const raw = platform.retainsSettingsMetadata
      ? { ...before, ...settings }
      : settings
    return { before, settings, raw }
  }

  function snapshot(raw: StoredSettings | null): Snapshot {
    // Keep generated IDs stable for unchanged legacy merge rules.
    if (confirmed && isEqual(raw, confirmed.raw))
      return { raw, settings: confirmed.settings }
    return { raw, settings: normalizeSettings(raw) }
  }

  async function read() {
    const owner = originalWrite
    const result = snapshot(
      await bounded(platform.loadSettings(), "Reading settings"),
    )
    // Include validated reads that never reach the cache (a provider can
    // discover a replacement during a save). A later match cannot undo it.
    if (
      owner &&
      owner === originalWrite &&
      !isEqual(result.raw, owner.submitted)
    ) {
      const profiles = result.settings.profiles
      // A replacement may introduce an Original for a previously absent
      // profile. A read of our own submitted file isn't a replacement.
      for (const id of new Set([
        ...Object.keys(owner.before),
        ...Object.keys(profiles),
      ])) {
        if (
          ownValue(profiles, id)?.originalLaunchOptions !==
          ownValue(owner.before, id)?.originalLaunchOptions
        )
          owner.conflicts.add(id)
      }
    }
    return result
  }

  function restorableProfiles() {
    const owner = originalWrite
    // Normal saves retain the existing confirmed/pending handoff. Once a
    // write is uncertain or a replacement was seen, require agreement.
    if (!isWritePending() && !owner?.conflicts.size)
      return persisted()?.profiles
    if (!owner || !issued || issued.revision !== fence.revision) return
    const latest = issued.changes.settings.profiles
    return Object.fromEntries(
      Object.entries(owner.before).filter(
        ([id, profile]) =>
          typeof profile?.originalLaunchOptions === "string" &&
          !owner.conflicts.has(id) &&
          profile.originalLaunchOptions ===
            owner.submitted.profiles[id]?.originalLaunchOptions &&
          profile.originalLaunchOptions === latest[id]?.originalLaunchOptions,
      ),
    )
  }

  let bindFence = options.bindFence
  async function readCurrent(observe = false) {
    // Bind before issuing the first read so it also observes any displaced
    // restore. Never swap fences on an already loaded account.
    if (bindFence) {
      const bound = await bounded(bindFence(), "Binding settings account")
      assertActive()
      if (bindFence) {
        bindFence = undefined
        fence = bound
        fences.set(platform, fence)
        observations = fence.recovery?.changes
        backups.owner = undefined
        backups = backupState(fence)
        backups.owner = owner
        if (fence.pending || fence.recovery) startRecovery()
      }
    }
    // Invalidating a pending first fetch reuses that fetch in TanStack.
    // Retry if the watcher saw a change since this request started.
    // Repeated changes must not hold the public API queue indefinitely.
    for (let attempt = 0; attempt < 3; attempt++) {
      const revision = watchRevision
      const request = read()
      // On platforms without a watcher the timeout check or a subsequent
      // refresh may be the only observation of a displaced restore.
      if (observe && observations) recordObservation(observations, request)
      const current = await request
      if (revision === watchRevision) return { ...current, revision }
    }
    throw new Error("Settings are changing externally. Please try again.")
  }

  const settingsQuery = {
    queryKey: settingsKey,
    networkMode: "always" as const,
    retry: false,
    structuralSharing: false,
    queryFn: async () => {
      // The old host may never reply. Read through the new adapter while
      // keeping edits and automatic Steam writes fenced until reconciliation.
      const fetched = await readCurrent(true)
      reads.set(fetched.settings, fetched)
      return fetched.settings
    },
    staleTime: 0,
    // Dismount needs the last persisted originals even with no mounted views.
    gcTime: Infinity,
  }
  const persisted = () => queryClient.getQueryData<Settings>(settingsKey)
  const store = observable(
    persisted() ?? normalizeSettings(),
    options.onSubscriberError,
  )
  const saveError = observable<Error | null>(null, options.onSubscriberError)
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
    assertActive()
    if (readOnly.state && !recovery) startRecovery()
    const saved = confirmed?.settings
    if (pending.length && saved && observations) {
      // Sample an external restore even while a save is in flight. Publishing
      // the sample would let an unconfirmed file authorize other operations.
      await readCurrent(true)
      return confirmed?.settings ?? saved
    }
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

  // The host request can outlive any number of bundles. Only the active
  // instance can verify its result or repair a displaced external restore.
  function startRecovery() {
    if (recovery) return recovery
    recovery = reconcile()
      .catch((error) => {
        // Keep the evidence and write exclusion. A later load can retry
        // verification if the replacement adapter was temporarily unavailable.
        if (!disposed)
          saveError.setState(() =>
            error instanceof Error ? error : new Error(String(error)),
          )
      })
      .finally(() => {
        recovery = undefined
      })
    if (!readOnly.state) readOnly.setState(() => true)
    return recovery
  }

  async function reconcile() {
    // At most two compensating writes per recovery attempt, including any
    // that outlive their deadline. A later manual refresh can retry safely.
    const maxDepth = (fence.recovery?.depth ?? 0) + 2
    while (!disposed) {
      await fence.pending
      await lastSave.catch(() => undefined)
      if (disposed) return
      const record = fence.recovery
      try {
        const actual =
          record && record.revision === fence.revision
            ? await checkForRestore(
                record.changes,
                record.depth,
                true,
                maxDepth,
              )
            : await readCurrent()
        if (disposed || !actual) return
        await publish(actual)
        if (disposed) return
        fence.recovery = undefined
        issued = undefined
        originalWrite = undefined
        observations = undefined
        finishLateCommit?.(actual)
        finishLateCommit = undefined
        readOnly.setState(() => false)
        return
      } catch (error) {
        // A repair can reject before or after replacing the file. Verify
        // that new request before deciding whether a retry is necessary.
        if (fence.recovery === record) throw error
      }
    }
  }

  async function whenWriteSettled(): Promise<void> {
    while (!disposed && isWritePending()) {
      if (!readOnly.state) {
        await (fence.pending ?? lastSave).catch(() => undefined)
      } else {
        await new Promise<void>((resolve) => {
          const stop = readOnly.subscribe(({ currentVal }) => {
            if (currentVal) return
            stop()
            resolve()
          })
        })
      }
    }
  }

  // An RPC can reject after replacing the file. A failed verification read
  // therefore needs the same recovery evidence and completion as a timeout.
  // Bind the result to this edit, even if a repair has since replaced issued.
  function unconfirmedSave(error: unknown, submitted: Settings): never {
    if (disposed || !issued) throw error
    const record = issued
    const reason = error instanceof Error ? error.message : String(error)
    const unconfirmed = new Error(
      `Settings save unconfirmed (${reason}). Refresh settings before retrying.`,
    )
    lateCommits.set(
      unconfirmed,
      new Promise((resolve) => {
        finishLateCommit = (actual) => {
          if (!actual || !isEqual(actual.raw, submitted))
            return resolve(undefined)
          // A verified file match doesn't undo a host durability failure.
          if (!record.depth && record.failure)
            lateWarnings.set(
              unconfirmed,
              new CommittedSaveError(record.failure, submitted).message,
            )
          resolve(actual.settings)
        }
      }),
    )
    fence.recovery = issued
    startRecovery()
    throw unconfirmed
  }

  // The backend has no compare-and-swap or cancellation API. Never start a
  // second whole-file write while a timed-out request could still land.
  async function write(changes: Observations, depth = 0) {
    assertActive()
    if (fence.pending)
      throw new Error("Previous settings write is still pending")
    const { settings } = changes
    const request = platform.saveSettings(settings).finally(() => {
      writing = false
      fence.pending = undefined
    })
    writing = true
    const revision = (fence.revision ?? 0) + 1
    fence.revision = revision
    const record: IssuedWrite = { changes, depth, revision }
    issued = record
    // A replacement owner must recheck this repair even if its RPC rejects
    // before writing, or the verification of a successful repair fails.
    if (depth && readOnly.state) fence.recovery = issued
    fence.pending = request.catch((error) => {
      record.failure = error instanceof Error ? error : new Error(String(error))
    })
    try {
      await bounded(request, "Saving settings")
    } catch (error) {
      if (writing && !disposed) {
        fence.recovery = issued
        startRecovery()
      }
      throw error
    }
  }

  // A watcher can see a restore after the last preflight but before the host
  // commits our write. Capture it immediately so it can be recovered.
  async function checkForRestore(
    changes: Observations,
    depth = 0,
    verify = false,
    maxDepth = 2,
  ): Promise<Snapshot | undefined> {
    if ((!changes.latest && !verify) || disposed) return
    for (let attempt = 0; attempt < 3; attempt++) {
      // Include new reads started while awaiting the check, even on a host
      // without a watcher. Never repair on the authority of an older reply.
      const latest = changes.latest
      const revision = fence.revision
      const observed = await latest
      // A transient verification failure must not discard the observation.
      const actual = await readCurrent().catch(() => readCurrent())
      if (disposed) return
      if (latest !== changes.latest || actual.revision !== watchRevision)
        continue
      if (revision !== fence.revision) return actual
      const committed = isEqual(actual.raw, changes.raw ?? changes.settings)
      // A refused repair leaves our own displaced write on disk. Keep the
      // target until a guarded retry succeeds or a newer file supersedes it.
      if (!committed && (!depth || !isEqual(actual.raw, changes.before)))
        return actual
      if (committed && observed === undefined)
        return verify ? actual : undefined
      if (isEqual(actual.raw, observed)) return actual
      if (depth >= maxDepth)
        throw new Error(
          "Unable to recover restored settings. Refresh to retry.",
        )
      // Keep observing the repair itself. Only a change during that write
      // can supersede its target, never a signal from the first write.
      const repair = prepareWrite(
        actual.raw,
        observed === undefined ? changes.settings : snapshot(observed).settings,
      )
      observations = repair
      await write(repair, depth + 1)
      return (
        (await checkForRestore(repair, depth + 1, false, maxDepth)) ?? {
          raw: repair.raw,
          settings: repair.settings,
        }
      )
    }
    throw new Error("Settings are changing externally. Please try again.")
  }

  async function persist(base: Settings, next: Settings) {
    if (isWritePending() || fence.pending)
      throw new Error("Previous settings write is still pending")
    const revision = fence.revision
    let current = await readCurrent()
    // A refresh begun before the optimistic edit may still be sampling the
    // file. Let it finish and redo preflight before issuing any host write.
    const query = queryClient
      .getQueryCache()
      .find({ queryKey: settingsKey, exact: true })
    if (query?.state.fetchStatus === "fetching" && query.promise) {
      await bounded(query.promise, "Refreshing settings")
      current = await readCurrent()
    }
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

    const changes = prepareWrite(current.raw, next)
    originalWrite = {
      before: current.settings.profiles,
      submitted: changes.raw,
      conflicts: new Set(),
    }
    observations = changes
    let committedError: CommittedSaveError | undefined
    try {
      await queryClient
        .getMutationCache()
        .build(queryClient, {
          networkMode: "always",
          retry: false,
          mutationFn: (writeChanges: Observations) => {
            if (
              revision !== fence.revision ||
              watchRevision !== current.revision ||
              concurrentRefresh()
            )
              throw new Error(
                "Settings changed externally. Please retry your edit.",
              )
            return write(writeChanges)
          },
        })
        .execute(changes)
    } catch (error) {
      // main.py can raise on directory fsync *after* os.replace. Reconcile
      // from disk before replaying later edits or telling an API caller.
      if (disposed || !issued) throw error
      const actual = await readCurrent(readOnly.state).catch(() => undefined)
      // A timeout read can already match our submission while a displaced
      // restore is still waiting for the host reply. Only recovery can decide.
      if (!actual || readOnly.state) unconfirmedSave(error, changes.raw)
      if (!isEqual(actual.raw, changes.raw)) {
        if (!isEqual(actual.raw, current.raw)) return conflict(actual)
        throw error
      }
      committedError = new CommittedSaveError(error, next)
    }
    const replacement = await checkForRestore(changes).catch((error) =>
      unconfirmedSave(error, changes.raw),
    )
    if (replacement) return conflict(replacement)
    await publish({ raw: changes.raw, settings: next })
    if (committedError) throw committedError
    return next
  }

  // Cache each optimistic result so normal saves never run a recipe twice.
  // If a predecessor fails, replay just the remaining edits in order.
  async function update(recipe: Parameters<SetSettings>[0]): Promise<Settings> {
    assertActive()
    if (isWritePending()) {
      const refused = Promise.reject<Settings>(pendingWriteError())
      if (!pending.length) lastSave = refused
      return refused
    }
    if (!persisted()) throw new Error("Settings have not loaded")
    let base = store.state
    let next = produce(base, recipe)
    // Even an apparent no-op (notably Restore) must pass preflight against
    // the latest file. persist() still skips an unchanged host write.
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
          if (!readOnly.state) {
            observations = undefined
            issued = undefined
            originalWrite = undefined
          }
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
            if (next !== base || visible !== store.state)
              store.setState(() => visible)
          }
          if (!pending.length && refreshAfterSave && !disposed) {
            refreshAfterSave = false
            void load().catch(() => undefined)
          }
        }
      })
    lastSave = save
    if (next !== base) store.setState(() => next)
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
    if (observations) recordObservation(observations, read())
    void queryClient.invalidateQueries({
      queryKey: settingsKey,
      exact: true,
      refetchType: "none",
    })
    if (pending.length) refreshAfterSave = true
    else void load().catch(() => undefined)
  })

  if (readOnly.state) startRecovery()

  // An older list response can land after a newer delete has hidden its
  // rows, even across reloads. Share exclusions and bounded waits, but
  // always use the current owner's adapter and query client for refreshes.
  function backupState(fence: SettingsWriteFence): BackupState {
    const state = (fence.backups ??= {
      deleting: new Map(),
      clearing: new Map(),
      adding: new Map(),
    })
    // Older bundles did not track additions.
    state.adding ??= new Map()
    return state
  }
  let backups = backupState(fence)
  function isBackupDeleting(profileKey: string, id: string) {
    const requests = backups.deleting.get(profileKey)
    if (requests)
      for (const request of requests)
        if (request.id === undefined || request.id === id) return true
    return false
  }

  const backupsQuery = (profileKey: string) => ({
    queryKey: backupsKey(profileKey),
    networkMode: "always" as const,
    retry: false,
    // Verification needs the complete host result, even if a different
    // pending deletion hides a surviving row from the actionable list.
    queryFn: () => bounded(platform.listBackups(profileKey), "Reading backups"),
  })

  async function refreshBackups(profileKey: string, beforeFetch?: () => void) {
    const query = backupsQuery(profileKey)
    // Replace even a pending first read. Reverting on cancellation would
    // publish cached rows as a successful read to both observers and callers.
    // Let a just-resolved retryer publish before starting the replacement.
    // Otherwise fetchQuery can rejoin its pre-mutation result.
    await queryClient.cancelQueries(
      { queryKey: query.queryKey, exact: true },
      { silent: true, revert: false },
    )
    beforeFetch?.()
    // Several quick mutations can supersede even the replacement read.
    // Join the latest fetch without cancelling it again.
    for (;;) {
      assertActive()
      try {
        return await queryClient.fetchQuery({ ...query, staleTime: 0 })
      } catch (error) {
        if (!isCancelledError(error) || !error.silent || disposed) throw error
      }
    }
  }

  function retireBackups(profileKey: string, backupId?: string) {
    const deleted = (item: OriginalLaunchOptionsBackup) =>
      backupId === undefined || item.id === backupId
    queryClient.setQueryData<OriginalLaunchOptionsBackup[]>(
      backupsKey(profileKey),
      (rows) => rows?.filter((item) => !deleted(item)),
    )
    return deleted
  }

  async function verifyDeletion(profileKey: string, backupId?: string) {
    // Check for survivors even when the host reported success and the
    // list is closed. A partially completed deletion is still a failure.
    const filter = { queryKey: backupsKey(profileKey), exact: true }
    // Retire the affected actions immediately while checking the result.
    // A failed unlink will put the row back on the next completed read.
    const release = markDeleting(profileKey, backupId)
    try {
      const deleted = retireBackups(profileKey, backupId)
      const remaining = await bounded(
        refreshBackups(profileKey, () => {
          // A just-resolved opening read can still publish during cancellation.
          // Retire that result before allowing the new read to expose failures.
          retireBackups(profileKey, backupId)
          release()
        }),
        "Verifying backup deletion",
      )
      if (remaining.some(deleted))
        throw new Error("Could not delete all requested backups.")
    } finally {
      release()
    }
    if (!queryClient.getQueryCache().find(filter)?.getObserversCount())
      await queryClient.invalidateQueries({ ...filter, refetchType: "none" })
  }

  async function refreshAddition(profileKey: string) {
    const filter = { queryKey: backupsKey(profileKey), exact: true }
    const cached = queryClient.getQueryCache().find(filter)
    if (cached?.getObserversCount() || cached?.state.fetchStatus === "fetching")
      await refreshBackups(profileKey)
    else await queryClient.invalidateQueries(filter)
  }

  const owner = { verifyDeletion, refreshAddition }
  backups.owner = owner

  function markDeleting(profileKey: string, backupId?: string) {
    // The host can remove a file long before it replies. Disable the
    // corresponding actions as soon as the user confirms the request.
    const requests =
      backups.deleting.get(profileKey) ?? new Set<{ id?: string }>()
    const deletion = { id: backupId }
    requests.add(deletion)
    backups.deleting.set(profileKey, requests)
    return () => {
      if (requests.delete(deletion) && !requests.size)
        backups.deleting.delete(profileKey)
    }
  }

  async function removeBackups(profileKey: string, backupId?: string) {
    const release = markDeleting(profileKey, backupId)
    retireBackups(profileKey, backupId)
    let request: Promise<void> | undefined
    try {
      // Include in-flight saves, even those issued by a retired bundle.
      const earlier = backups.adding.get(profileKey)
      if (backupId === undefined && earlier) {
        await bounded(
          Promise.allSettled(earlier),
          "Waiting for previous backup saves",
        )
        assertWritable()
      }
      request =
        backupId === undefined
          ? platform.deleteAllBackups(profileKey)
          : platform.deleteBackup(profileKey, backupId)
      await bounded(
        request,
        backupId === undefined ? "Deleting backups" : "Deleting backup",
      )
    } catch (error) {
      release()
      // The file may already be gone despite a missing or rejected reply.
      // Hide stale actions immediately and reconcile again on late settlement.
      const refresh = () => {
        void backups.owner
          ?.verifyDeletion(profileKey, backupId)
          .catch(() => undefined)
      }
      refresh()
      if (error instanceof OperationTimeout)
        void request?.then(refresh, refresh)
      throw error
    }
    // The current owner takes over the exclusion synchronously and starts
    // a fresh read, even if a different bundle issued the request.
    release()
    await backups.owner?.verifyDeletion(profileKey, backupId)
  }

  return {
    queryClient,
    settingsQuery,
    store,
    saveError,
    readOnly,
    isWritePending,
    hasOriginalConflict: (profileKey: string) =>
      originalWrite?.conflicts.has(profileKey) ?? false,
    isActive: () => !disposed && backups.owner === owner,
    whenWriteSettled,
    restorableProfiles,
    inFlightSettings: () => issued?.changes.settings,
    actions,
    load,
    update,
    committedSettings: (error: unknown) =>
      error instanceof CommittedSaveError ? error.settings : undefined,
    // Only the unconfirmed edit carries a completion. Failed preflights and
    // refused edits behind a slow write cannot claim its result.
    lateCommit: (error: unknown): Promise<Settings | undefined> | undefined =>
      error instanceof Error ? lateCommits.get(error) : undefined,
    lateWarning: (error: unknown) =>
      error instanceof Error ? lateWarnings.get(error) : undefined,
    persisted,
    flush: () => lastSave,
    backupsQuery,
    isBackupDeleting,
    async saveBackup(profileKey: string, command: string) {
      assertWritable()
      const previous = backups.clearing.get(profileKey)
      if (previous) {
        await Promise.allSettled(previous)
        assertWritable()
        if (backups.clearing.has(profileKey))
          throw new Error("Another backup deletion is still pending")
      }
      const request = platform.saveBackup(profileKey, command)
      const additions =
        backups.adding.get(profileKey) ?? new Set<Promise<void>>()
      additions.add(request)
      backups.adding.set(profileKey, additions)
      // Track the actual insertion, independent of list refreshes and the
      // caller's bounded wait. A timeout does not cancel the host operation.
      const saved = request
        .finally(() => {
          additions.delete(request)
          if (!additions.size) backups.adding.delete(profileKey)
        })
        .then(() => backups.owner?.refreshAddition(profileKey))
      await bounded(saved, "Saving backup")
    },
    async deleteBackup(profileKey: string, backupId: string) {
      assertWritable()
      await removeBackups(profileKey, backupId)
    },
    async deleteAllBackups(profileKey: string) {
      assertWritable()
      const removal = removeBackups(profileKey)
      const removals =
        backups.clearing.get(profileKey) ?? new Set<Promise<void>>()
      removals.add(removal)
      backups.clearing.set(profileKey, removals)
      try {
        await removal
      } finally {
        removals.delete(removal)
        if (!removals.size) backups.clearing.delete(profileKey)
      }
    },
    dispose() {
      if (disposed) return
      if (issued && issued.revision === fence.revision) fence.recovery = issued
      disposed = true
      if (backups.owner === owner) backups.owner = undefined
      finishLateCommit?.()
      finishLateCommit = undefined
      stopWatching?.()
      unsubscribe()
    },
  }
}

export type SettingsService = ReturnType<typeof createSettingsService>
