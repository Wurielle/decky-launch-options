import { QueryClient } from "@tanstack/query-core"
import { Store } from "@tanstack/store"
import { produce } from "immer"
import type { PlatformAdapter } from "./adapters/index.ts"
import type { Settings } from "./shared.ts"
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

export function createSettingsService(
  platform: PlatformAdapter,
  queryClient = new QueryClient(),
) {
  const settingsQuery = {
    queryKey: settingsKey,
    queryFn: async () => normalizeSettings(await platform.loadSettings()),
    staleTime: Infinity,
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
      event.query.queryKey[0] !== settingsKey[0] ||
      pending.length
    )
      return
    const saved = persisted()
    if (saved) store.setState(() => saved)
  })

  // Consumers outside the editor (including the public API) need the data
  // the launcher can actually read, even while the UI shows pending edits.
  function load() {
    return queryClient.fetchQuery(settingsQuery)
  }

  function assertActive() {
    if (disposed) throw new Error("Settings service has been disposed")
  }

  // Cache each optimistic result so normal saves never run a recipe twice.
  // If a predecessor fails, replay just the remaining edits in order.
  async function update(recipe: Parameters<SetSettings>[0]): Promise<Settings> {
    assertActive()
    if (!persisted()) throw new Error("Settings have not loaded")
    let next = produce(store.state, recipe)
    if (next === store.state && !pending.length) return next
    const previousError = saveError.state
    let replayError: unknown
    pending.push((base) => {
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
          if (replayError) throw replayError
          if (next === persisted()) return next
          await queryClient
            .getMutationCache()
            .build(queryClient, {
              mutationFn: (settings: Settings) => {
                // A paused mutation can resume after the plugin has dismounted.
                assertActive()
                return platform.saveSettings(settings)
              },
            })
            .execute(next)
          await queryClient.cancelQueries({ queryKey: settingsKey })
          queryClient.setQueryData(settingsKey, next)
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
    void queryClient.invalidateQueries({
      queryKey: settingsKey,
      refetchType: "all",
    })
  })

  const invalidateBackups = (profileKey: string) =>
    queryClient.invalidateQueries({ queryKey: backupsKey(profileKey) })

  return {
    queryClient,
    settingsQuery,
    store,
    saveError,
    actions,
    load,
    update,
    persisted,
    flush: () => lastSave,
    backupsQuery: (profileKey: string) => ({
      queryKey: backupsKey(profileKey),
      queryFn: () => platform.listBackups(profileKey),
    }),
    async saveBackup(profileKey: string, command: string) {
      await platform.saveBackup(profileKey, command)
      await invalidateBackups(profileKey)
    },
    async deleteBackup(profileKey: string, backupId: string) {
      await platform.deleteBackup(profileKey, backupId)
      await invalidateBackups(profileKey)
    },
    async deleteAllBackups(profileKey: string) {
      await platform.deleteAllBackups(profileKey)
      await invalidateBackups(profileKey)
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
