import type { Notification } from "launch-options-core/adapters"
import type { RecipeImportSave } from "launch-options-core/machines/recipe-import"
import {
  launchOptionFactory,
  type Recipe,
  type Settings,
} from "launch-options-core/shared"
import { catalogQuery, describeError, supportsDesktopRecipe } from "./catalog"
import type { SavedStore } from "launch-options-core/recipe-store/store"
import type { createPresetActions } from "launch-options-core/app-presets/actions"
import {
  presetQueryOptions,
  type PresetDiscovery,
  type PresetFetcher,
} from "./discovery"
import {
  type AppPreset,
  bindPresetToApp,
  isPresetSelected,
  prepareRecipeImport,
  resolvePreset,
  reviewPresetRecipe,
} from "launch-options-core/app-presets/model"

export function presetRestorationQuery(
  queryKey: readonly string[],
  persistence: { readonly ready: Promise<unknown> },
) {
  return {
    queryKey,
    queryFn: () => persistence.ready.then(() => true),
    staleTime: Infinity,
    gcTime: Infinity,
    // Restoring local data must also run when the network is offline.
    networkMode: "always" as const,
  }
}

export function presetQueries(
  stores: SavedStore[],
  appid: string,
  fetcher: PresetFetcher,
  restoring: boolean,
) {
  return stores.flatMap((store) =>
    [appid, "*"].map((scope) => ({
      ...presetQueryOptions(store, scope, fetcher),
      enabled: !restoring,
    })),
  )
}

interface DiscoveryResult {
  data?: PresetDiscovery
  error?: Error | null
  isFetching: boolean
  isPending: boolean
}

export function presetList(
  sources: SavedStore[],
  appid: string,
  queries: DiscoveryResult[],
  restoring: boolean,
  settings: Settings,
  profileKey: string,
  term = "",
) {
  const populated = sources
    .map((source, index) => {
      const game = queries[index * 2]
      const global = queries[index * 2 + 1]
      const presets = [
        ...(game.data?.presets ?? []).map((item) =>
          bindPresetToApp(item, source, appid),
        ),
        ...(global.data?.presets ?? []).map((item) =>
          bindPresetToApp(item, source, appid, "*"),
        ),
      ]
      const matches = presets
        .filter((preset) => preset.name.toLowerCase().includes(term))
        .map((preset) => {
          let selected = false
          try {
            selected = isPresetSelected(preset, settings, profileKey)
          } catch {
            // A conflicting definition may still be inspected but never checked.
          }
          return { preset, selected }
        })
      return {
        ...source,
        hasPresets: presets.length > 0,
        game: matches.filter(({ preset }) => preset.sourceAppid !== "*"),
        global: matches.filter(({ preset }) => preset.sourceAppid === "*"),
        errors: [
          ...new Set(
            [game, global].flatMap((query) => [
              ...(query.error ? [query.error.message] : []),
              ...(query.data?.errors ?? []),
            ]),
          ),
        ],
      }
    })
    .filter((store) => store.hasPresets)
  const hasMatches = populated.some(
    (store) => store.game.length || store.global.length,
  )
  return {
    stores: populated.filter(
      (store) =>
        store.game.length || store.global.length || store.errors.length,
    ),
    hasMatches,
    hasPresets: populated.length > 0,
    fetching: queries.some((query) => query.isFetching),
    pending:
      restoring ||
      (!hasMatches &&
        queries.some(
          (query) => !query.data && (query.isFetching || query.isPending),
        )),
  }
}

export function presetCatalogQuery(
  preset: AppPreset,
  settings: Settings,
  fetcher: PresetFetcher,
) {
  let enabled = true
  try {
    enabled = resolvePreset(preset, settings).missing.length > 0
  } catch {
    // Preserve the catalog preview for inspection of invalid presets.
  }
  return { ...catalogQuery(preset.store.store, fetcher), enabled }
}

function resolveReview(
  preset: AppPreset,
  settings: Settings,
  catalog: Recipe[],
) {
  const recipes = catalog.filter(supportsDesktopRecipe)
  const previewOptions = recipes
    .filter((recipe) =>
      preset.launchOptions.some(
        (reference) => reference.recipeId === recipe.id,
      ),
    )
    .flatMap(
      (recipe) =>
        prepareRecipeImport(recipe, preset.store, settings).launchOptions ?? [],
    )
    .map(launchOptionFactory)
  let resolution: ReturnType<typeof resolvePreset> = {
    selected: [],
    missing: preset.launchOptions,
    protectedOptions: [],
    hidden: [],
  }
  let validationError = ""
  try {
    // Validate the full known set, even when only a subset is installed.
    resolution = resolvePreset(preset, settings, previewOptions)
  } catch (error) {
    validationError = describeError(error) || "Invalid preset."
    try {
      resolution = resolvePreset(preset, settings)
    } catch {
      // The installed subset also conflicts. Keep all references visible.
    }
  }
  const ids = [...new Set(resolution.missing.map((item) => item.recipeId))]
  const missingRecipes = ids
    .map((id) => recipes.find((recipe) => recipe.id === id))
    .filter((recipe) => recipe !== undefined)
  const unavailableRecipeIds = ids.filter(
    (id) => !recipes.some((recipe) => recipe.id === id),
  )
  const items = preset.launchOptions.map((reference) => ({
    reference,
    option:
      resolution.selected.find(
        (item) => item.id === reference.launchOptionId,
      ) ?? previewOptions.find((item) => item.id === reference.launchOptionId),
    missing: resolution.missing.includes(reference),
    skipped:
      resolution.hidden.includes(reference) ||
      resolution.protectedOptions.some((item) => item.reference === reference),
  }))
  return {
    resolution,
    previewOptions,
    validationError,
    missingRecipes,
    unavailableRecipeIds,
    items,
  }
}

type Actions = ReturnType<typeof createPresetActions>
type ReviewRecipe = (
  recipe: Recipe,
  options: { save: RecipeImportSave; signal: AbortSignal },
) => Promise<boolean>
interface Inputs extends Actions {
  settings: Settings
  loading: boolean
  onNotify: (notice: Notification) => void
}

// One controller per dialog. Keep the synchronous lock across renders, while
// each action closes over the exact preview and settings the user reviewed.
export function createPresetController(
  setBusy: (busy: boolean) => void,
  setError: (error: string) => void,
) {
  let lifecycle = new AbortController()
  let busy = false
  function cancel() {
    lifecycle.abort()
  }
  return {
    attach(signal: AbortSignal) {
      if (lifecycle.signal.aborted) lifecycle = new AbortController()
      if (signal.aborted) cancel()
      else signal.addEventListener("abort", cancel, { once: true })
      return () => {
        signal.removeEventListener("abort", cancel)
        cancel()
      }
    },
    connect(
      preset: AppPreset,
      inputs: Inputs,
      recipes: Recipe[],
      reviewRecipe: ReviewRecipe,
      onClose: () => void,
    ) {
      const { settings, loading, savePresetRecipe, applyAppPreset, onNotify } =
        inputs
      const {
        resolution,
        previewOptions,
        validationError,
        missingRecipes,
        unavailableRecipeIds,
        items,
      } = resolveReview(preset, settings, recipes)
      const disabled = loading || !!validationError
      async function run(action: (signal: AbortSignal) => Promise<void>) {
        const { signal } = lifecycle
        if (disabled || busy || signal.aborted) return
        busy = true
        setBusy(true)
        setError("")
        try {
          await action(signal)
        } catch (error) {
          if (!signal.aborted) setError(describeError(error))
        } finally {
          busy = false
          if (!signal.aborted) setBusy(false)
        }
      }
      return {
        items,
        missingRecipes,
        unavailableRecipeIds,
        disabled,
        validationError,
        hasMissing: resolution.missing.length > 0,
        close() {
          cancel()
          onClose()
        },
        review: (recipe: Recipe) =>
          run(async (signal) => {
            if (!missingRecipes.includes(recipe)) return
            const validate = reviewPresetRecipe(recipe.launchOptions, settings)
            await reviewRecipe(
              prepareRecipeImport(recipe, preset.store, settings),
              {
                signal,
                save: async (options, merges) => {
                  if (!signal.aborted)
                    await savePresetRecipe(options, merges, validate)
                },
              },
            )
          }),
        apply: () =>
          run(async (signal) => {
            const outcome = await applyAppPreset(
              preset,
              previewOptions,
              resolution,
            )
            if (signal.aborted) return
            cancel()
            onClose()
            onNotify({
              tone: "success",
              title: `Applied ${preset.name} preset`,
              body: `${outcome.selected} launch option${outcome.selected === 1 ? "" : "s"} applied`,
            })
          }),
      }
    },
  }
}
