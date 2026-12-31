import {
  supportsRecipeEnvironment,
  type Recipe,
} from "launch-options-core/shared"
import type { Notification } from "launch-options-core/adapters"
import {
  downloadHttpError,
  fetchPresetResource,
  type PresetFetcher,
} from "./discovery"
import { prepareRecipeImport } from "launch-options-core/app-presets/model"
import {
  getRecipesUrl,
  readRecipeCatalog,
} from "launch-options-core/recipe-store/recipes"
import {
  defaultRecipeStore,
  deleteStore,
  getStores,
  moveStore,
  parseStore,
  saveStore,
  updateStore,
  type GithubStore,
  type SavedStore,
  type StoreStorage,
} from "launch-options-core/recipe-store/store"

export function describeError(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export function storeTab(stores: SavedStore[], requested?: string) {
  if (
    requested === "stores" ||
    (requested && stores.some(({ url }) => `store:${url}` === requested))
  )
    return requested
  return stores[0] ? `store:${stores[0].url}` : "stores"
}

async function downloadCatalog(
  url: string,
  fetcher: PresetFetcher,
  signal: AbortSignal,
) {
  const response = await fetchPresetResource(
    `${url}?_=${Date.now()}`,
    fetcher,
    signal,
    "catalog",
  )
  if (!response.ok) throw downloadHttpError(response.status, "recipes")
  const recipes = await readRecipeCatalog(response)
  signal.throwIfAborted()
  return recipes
}

// One canonical cache entry for a catalog, whether discovered via the store
// browser or a missing preset reference. Only the browser sorts the results.
export function catalogQuery(store: GithubStore, fetcher: PresetFetcher) {
  const url = getRecipesUrl(store)
  return {
    queryKey: ["store-recipes", url],
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      signal.throwIfAborted()
      // Bound the entire wait, including queued work. The bridge keeps its
      // slot until settlement even after the query becomes retryable.
      const request = new AbortController()
      const cancel = () => request.abort(signal.reason)
      signal.addEventListener("abort", cancel, { once: true })
      const timer = setTimeout(() => {
        request.abort(new Error("Recipe download timed out. Please try again."))
      }, 15_000)
      const aborted = new Promise<never>((_, reject) => {
        request.signal.addEventListener(
          "abort",
          () => reject(request.signal.reason),
          { once: true },
        )
      })
      try {
        return await Promise.race([
          downloadCatalog(url, fetcher, request.signal),
          aborted,
        ])
      } finally {
        clearTimeout(timer)
        signal.removeEventListener("abort", cancel)
      }
    },
  }
}

// The build target (or browser preview server) is independent of Steam
// discovery. Public catalogs are available even if the library failed to load.
export function supportsDesktopRecipe(recipe: Recipe) {
  const platform = import.meta.env.DLO_PLATFORM
  if (platform === "windows" || platform === "win32")
    return supportsRecipeEnvironment(recipe, "windows")
  if (platform === "linux") return supportsRecipeEnvironment(recipe, "linux")
  return !("environments" in recipe)
}

export function browseRecipes(
  store: GithubStore,
  fetcher: PresetFetcher,
  search: string,
) {
  const query = search.trim().toLocaleLowerCase()
  return {
    ...catalogQuery(store, fetcher),
    enabled: store.type === "github",
    select: (data: Recipe[]) =>
      data
        .filter(
          (recipe) =>
            supportsDesktopRecipe(recipe) &&
            recipe.name.toLocaleLowerCase().includes(query),
        )
        .sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
        ),
  }
}

export function recipeForReview(
  recipe: Recipe,
  store: GithubStore,
  url?: string,
) {
  return url && recipe.id ? prepareRecipeImport(recipe, { url, store }) : recipe
}

class StoreUrlError extends Error {}

function parseStoreUrl(url: string) {
  let source: URL
  try {
    source = new URL(url.trim())
  } catch (error) {
    throw new StoreUrlError(describeError(error))
  }
  if (source.protocol !== "http:" && source.protocol !== "https:")
    throw new StoreUrlError("Enter an HTTP or HTTPS URL to a store JSON file.")
  return source
}

export function createRecipeStores(
  fetcher: PresetFetcher,
  storage: () => StoreStorage,
) {
  const pending = new Map<string, AbortController>()

  async function download(url: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const source = parseStoreUrl(url)
    const response = await fetcher(source.href)
    signal.throwIfAborted()
    if (!response.ok)
      throw new Error(`Could not download store (HTTP ${response.status}).`)
    const store = parseStore(await response.json())
    signal.throwIfAborted()
    return { url: source.href, store }
  }

  function cancelUpdate(url: string) {
    pending.get(url)?.abort()
    pending.delete(url)
  }

  return {
    read() {
      try {
        return { stores: getStores(storage()), error: "" }
      } catch (error) {
        return { stores: [], error: describeError(error) }
      }
    },
    async add(
      url: string,
      signal: AbortSignal,
      notify: (notice: Notification) => void,
    ) {
      const item = await download(url, signal)
      signal.throwIfAborted()
      saveStore(item.url, item.store, storage())
      cancelUpdate(item.url)
      notify({ tone: "success", title: "Store added", body: item.store.name })
    },
    manage(
      onStores: (stores: SavedStore[]) => void,
      onError: (message: string) => void,
      notify: (notice: Notification) => void,
    ) {
      const updates = new Set<AbortController>()
      const accept = (stores: SavedStore[]) => {
        onStores(stores)
        onError("")
      }
      const change = (action: () => SavedStore[]) => {
        try {
          accept(action())
        } catch (error) {
          onError(describeError(error))
        }
      }
      return {
        dispose() {
          for (const [url, operation] of pending) {
            if (updates.has(operation)) cancelUpdate(url)
          }
          updates.clear()
        },
        refresh: () => change(() => getStores(storage())),
        move: (url: string, direction: -1 | 1) =>
          change(() => moveStore(url, direction, storage())),
        remove: (url: string) =>
          change(() => {
            cancelUpdate(url)
            return deleteStore(url, storage())
          }),
        async update(url: string) {
          if (pending.has(url)) return
          const operation = new AbortController()
          updates.add(operation)
          pending.set(url, operation)
          onError("")
          try {
            const { store } = await download(url, operation.signal)
            if (operation.signal.aborted) return
            const stores = updateStore(url, store, storage())
            accept(stores)
            if (stores.some((item) => item.url === url))
              notify({
                tone: "success",
                title: "Store metadata updated",
                body: store.name,
              })
          } catch (error) {
            if (!operation.signal.aborted) onError(describeError(error))
          } finally {
            updates.delete(operation)
            if (pending.get(url) === operation) pending.delete(url)
          }
        },
      }
    },
  }
}

export function hasDefaultStore(stores: SavedStore[]) {
  return stores.some(({ url }) => url === defaultRecipeStore.url)
}

export type StoreFormOperation = "paste" | "add"
export type StoreFormError = { message: string; invalidUrl: boolean }

export function createStoreForm(callbacks: {
  add: (url: string, signal: AbortSignal) => Promise<void>
  onAdded: () => void
  onUrl: (url: string) => void
  onError: (error?: StoreFormError) => void
  onBusy: (operation: StoreFormOperation | null) => void
}) {
  let lifecycle = new AbortController()
  let pending = false
  async function run(
    operation: StoreFormOperation,
    action: (signal: AbortSignal) => Promise<void>,
  ) {
    const { signal } = lifecycle
    if (pending || signal.aborted) return
    pending = true
    callbacks.onBusy(operation)
    callbacks.onError()
    try {
      await action(signal)
    } catch (error) {
      if (!signal.aborted)
        callbacks.onError({
          message: describeError(error),
          invalidUrl: error instanceof StoreUrlError,
        })
    } finally {
      if (!signal.aborted) {
        pending = false
        callbacks.onBusy(null)
      }
    }
  }
  return {
    attach() {
      if (lifecycle.signal.aborted) {
        lifecycle = new AbortController()
        pending = false
      }
      return () => lifecycle.abort()
    },
    paste: (read: (signal: AbortSignal) => Promise<string>) =>
      run("paste", async (signal) => {
        const text = (await read(signal)).trim()
        if (signal.aborted) return
        if (!text) throw new Error("Clipboard is empty.")
        callbacks.onUrl(text)
      }),
    add: (url: string) =>
      run("add", async (signal) => {
        await callbacks.add(url, signal)
        if (!signal.aborted) callbacks.onAdded()
      }),
  }
}
