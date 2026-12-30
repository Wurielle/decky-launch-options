import {
  QueryClient,
  QueryObserver,
  onlineManager,
} from "@tanstack/react-query"
import { afterEach, expect, test, vi } from "vitest"
import { defaultRecipeStore as source } from "launch-options-core/recipe-store/store"
import { bindPresetToApp } from "launch-options-core/app-presets/model"
import { browseRecipes, createRecipeStores } from "./catalog"
import { presetQueryOptions } from "./discovery"
import { createPresetPersistence, presetPersistenceKey } from "./persistence"
import { presetCatalogQuery, presetList } from "./workflow"

const definition = {
  id: "quality",
  name: "Quality",
  author: "Example",
  description: "",
  notes: [],
  launchOptions: [{ recipeId: "renderer", launchOptionId: "fast" }],
}
const settings = {
  profiles: {},
  launchOptions: [],
  environmentVariableMerges: [],
}
const response = (body: unknown, status = 200) => ({
  ok: status === 200,
  status,
  json: async () => body,
})
const list = [{ type: "file", name: "quality.json" }]
const second = {
  url: "https://example.test/other",
  store: {
    ...source.store,
    github: { repository: "example/other", branch: "main" },
  },
}

afterEach(() => {
  localStorage.clear()
  onlineManager.setOnline(true)
})

test("offline restart restores both scopes, never catalogs or transient errors, and reconnect refreshes stale data", async () => {
  const client = new QueryClient()
  const cache = createPresetPersistence(client)
  await cache.start()
  const fetcher = vi.fn(async (url: string) =>
    response(url.includes("api.github.com") ? list : definition),
  )
  const options = ["42", "*"].map((scope) =>
    presetQueryOptions(source, scope, fetcher),
  )
  for (const option of options) {
    const data = await client.fetchQuery(option)
    client.setQueryData(
      option.queryKey,
      { ...data, errors: ["Offline"] },
      { updatedAt: Date.now() - 604800000 },
    )
  }
  client.setQueryData(["store-recipes", "test"], [{ name: "Transient" }])
  await cache.save()
  await vi.waitFor(() => {
    const saved = JSON.parse(localStorage.getItem(presetPersistenceKey)!)
    expect(saved.clientState.queries).toHaveLength(2)
    expect(JSON.stringify(saved)).not.toMatch(/Offline|Transient/)
  })
  cache.stop()
  client.clear()
  const reopened = new QueryClient()
  const restored = createPresetPersistence(reopened)
  onlineManager.setOnline(false)
  reopened.mount()
  await restored.start()
  const observer = new QueryObserver(reopened, options[0])
  const stop = observer.subscribe(() => {})
  try {
    for (const option of options)
      expect(reopened.getQueryData(option.queryKey)).toEqual({
        presets: [definition],
        errors: [],
      })
    expect(observer.getCurrentResult().isPaused).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(4)
    onlineManager.setOnline(true)
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(6))
  } finally {
    stop()
    restored.stop()
    reopened.unmount()
    reopened.clear()
  }
})

test("partial discovery keeps known files, updates peers and reports errors only for populated stores", async () => {
  const client = new QueryClient()
  const fetcher = async (url: string) => {
    if (url.includes("api.github.com"))
      return response([...list, { type: "file", name: "new.json" }])
    return url.endsWith("quality.json")
      ? response(null, 503)
      : response({ ...definition, id: "new", name: "Updated" })
  }
  const option = presetQueryOptions(source, "*", fetcher)
  client.setQueryData(
    option.queryKey,
    { presets: [definition], errors: [] },
    { updatedAt: 1 },
  )
  const result = await client.fetchQuery(option)
  const failed = {
    isPending: false,
    isFetching: false,
    error: new Error("Offline"),
  }
  const rows = presetList(
    [second, source],
    "42",
    [failed, failed, failed, { ...failed, error: null, data: result }],
    false,
    settings,
    "42",
  )
  expect(rows.pending).toBe(false)
  expect(rows.stores.map((s) => s.url)).toEqual([source.url])
  expect(rows.stores[0].errors).toEqual([
    "Offline",
    "Could not download presets (HTTP 503).",
  ])
  expect(rows.stores[0].global.map((row) => row.preset.id)).toEqual([
    "quality",
    "new",
  ])
  expect(
    client.getQueryData(presetQueryOptions(second, "*", fetcher).queryKey),
  ).toBeUndefined()
  client.clear()
})

test("metadata retry preserves store order and the full catalog is shared with missing recipe review", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(response(second.store))
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce(response({ ...second.store, name: "Updated" }))
  const stores = createRecipeStores(fetcher, () => localStorage)
  const onError = vi.fn()
  await stores.add(second.url, new AbortController().signal, vi.fn())
  const manager = stores.manage(vi.fn(), onError, vi.fn())
  await manager.update(second.url)
  expect(onError).toHaveBeenLastCalledWith("Offline")
  expect(stores.read().stores).toEqual([source, second])
  await manager.update(second.url)
  expect(stores.read().stores.map((s) => s.store.name)).toEqual([
    source.store.name,
    "Updated",
  ])
  manager.dispose()
  const client = new QueryClient()
  const catalog = vi.fn(async () =>
    response([
      {
        id: "renderer",
        name: "Renderer",
        launchOptions: [{ id: "fast", name: "Fast", on: "--fast" }],
      },
    ]),
  )
  const browse = browseRecipes(second.store, catalog, "other")
  expect(browse.select(await client.fetchQuery(browse))).toEqual([])
  const preset = bindPresetToApp(definition, second, "42")
  const missing = presetCatalogQuery(preset, settings, catalog)
  expect(missing.enabled).toBe(true)
  expect((await client.fetchQuery(missing))[0].id).toBe("renderer")
  expect(catalog).toHaveBeenCalledTimes(1)
  client.clear()
})
