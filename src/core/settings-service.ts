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
  let pending = 0
  let lastSave = Promise.resolve()

  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type !== "updated" ||
      event.action.type !== "success" ||
      event.query.queryKey[0] !== settingsKey[0] ||
      pending
    )
      return
    const saved = persisted()
    if (saved) store.setState(() => saved)
  })

  async function load() {
    await queryClient.fetchQuery(settingsQuery)
    return store.state
  }

  // Edits are visible immediately, but the query cache only contains confirmed
  // saves. Serialize whole-file writes so a slow save cannot undo a later edit.
  function update(recipe: Parameters<SetSettings>[0]): Promise<void> {
    if (!persisted()) throw new Error("Settings have not loaded")
    const next = produce(store.state, recipe)
    if (next === store.state) return pending ? lastSave : Promise.resolve()
    pending++
    const save = lastSave
      .catch(() => undefined)
      .then(async () => {
        try {
          await queryClient
            .getMutationCache()
            .build(queryClient, {
              mutationFn: (settings: Settings) =>
                platform.saveSettings(settings),
            })
            .execute(next)
          // An older external read must not overwrite this confirmed write.
          await queryClient.cancelQueries({ queryKey: settingsKey })
          queryClient.setQueryData(settingsKey, next)
          saveError.setState(() => null)
        } catch (error) {
          saveError.setState(() =>
            error instanceof Error ? error : new Error(String(error)),
          )
          throw error
        } finally {
          pending--
          const saved = persisted()
          if (!pending && saved) store.setState(() => saved)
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
      stopWatching?.()
      unsubscribe()
    },
  }
}

export type SettingsService = ReturnType<typeof createSettingsService>
