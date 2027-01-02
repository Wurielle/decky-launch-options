import {
  QueryClient,
  QueryObserver,
  onlineManager,
} from "@tanstack/react-query"
import { afterEach, expect, test, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import { launchOptionFactory, profileFactory } from "launch-options-core/shared"
import { defaultRecipeStore as source } from "launch-options-core/recipe-store/store"
import { bindPresetToApp } from "launch-options-core/app-presets/model"
import { openCatalog } from "../desktop-core"
import { browseRecipes, createRecipeStores, recipeForReview } from "./catalog"
import { presetQueryOptions } from "./discovery"
import { createPresetPersistence, presetPersistenceKey } from "./persistence"
import { useReview } from "./review"
import {
  createPresetController,
  presetCatalogQuery,
  presetList,
} from "./workflow"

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
  vi.unstubAllEnvs()
  localStorage.clear()
  onlineManager.setOnline(true)
})

test.each([
  ["win32", "windows"],
  ["windows", "windows"],
  ["linux", "linux"],
])(
  "browsing without a library uses the %s host, including search",
  async (platform, host) => {
    vi.stubEnv("DLO_PLATFORM", platform)
    const recipes = ["windows", "linux", "decky", "future"].map((id) => ({
      name: id,
      environments: [id],
      launchOptions: [],
    }))
    const catalog = async () =>
      response([
        ...recipes,
        { name: "Both", environments: [host, "decky"], launchOptions: [] },
        { name: "Legacy", launchOptions: [] },
        { name: "Hidden", environments: [], launchOptions: [] },
        { name: "Invalid", environments: [host, null], launchOptions: [] },
      ])
    const browse = browseRecipes(source.store, catalog, "")
    const client = new QueryClient()
    const data = await client.fetchQuery(browse)
    expect(browse.select(data).map((recipe) => recipe.name)).toEqual([
      "Both",
      "Legacy",
      host,
    ])
    expect(browseRecipes(source.store, catalog, "DECK").select(data)).toEqual(
      [],
    )
    expect(browseRecipes(source.store, catalog, host).select(data)).toEqual(
      recipes.filter((recipe) => recipe.name === host),
    )
    client.clear()
  },
)

test("unknown desktop platforms only offer untagged recipes", () => {
  vi.stubEnv("DLO_PLATFORM", "unknown")
  const legacy = { name: "Legacy", launchOptions: [] }
  const browse = browseRecipes(source.store, vi.fn(), "")
  expect(
    browse.select([
      legacy,
      { ...legacy, environments: ["linux", "windows", "decky"] },
      { ...legacy, environments: ["unknown"] },
    ]),
  ).toEqual([legacy])
})

const deckyRecipe = {
  id: "renderer",
  name: "Decky renderer",
  environments: ["decky"],
  launchOptions: [{ id: "fast", name: "Remote option", on: "--remote" }],
}

test("direct review rejects unsupported recipes before either import action", async () => {
  const notify = vi.fn()
  const catalog = await openCatalog(7, true, {
    updateRunner: vi.fn(),
    synced: vi.fn(),
    notify,
  })
  const review = renderHook(() => useReview(catalog.settings, notify))
  try {
    const prepared = recipeForReview(deckyRecipe, source.store, source.url)
    expect(await review.result.current.open(prepared)).toBe(false)
    expect(review.result.current.dialog).toBeUndefined()
    expect(notify).not.toHaveBeenCalled()
  } finally {
    review.unmount()
    catalog.dispose()
  }
})

test("preset recovery hides unsupported recipes but respects already imported options", async () => {
  const preset = bindPresetToApp(definition, source, "42")
  const controller = createPresetController(vi.fn(), vi.fn())
  const review = vi.fn()
  const inputs = {
    settings,
    loading: false,
    onNotify: vi.fn(),
    applyAppPreset: vi.fn(),
    savePresetRecipe: vi.fn(),
  }
  const missing = controller.connect(
    preset,
    inputs,
    [deckyRecipe],
    review,
    vi.fn(),
  )
  expect(missing.unavailableRecipeIds).toEqual(["renderer"])
  expect(missing.missingRecipes).toEqual([])
  expect(missing.items[0].option).toBeUndefined()
  await missing.review(deckyRecipe)
  expect(review).not.toHaveBeenCalled()
  expect(inputs.savePresetRecipe).not.toHaveBeenCalled()

  const local = launchOptionFactory({
    id: "fast",
    name: "Local",
    on: "--saved",
  })
  const saved = {
    ...settings,
    profiles: { "42": profileFactory({ state: { fast: true } }) },
    launchOptions: [local],
  }
  const before = structuredClone(saved)
  const installed = controller.connect(
    preset,
    { ...inputs, settings: saved },
    [deckyRecipe],
    review,
    vi.fn(),
  )
  expect(installed.hasMissing).toBe(false)
  expect(installed.items[0].option).toEqual(local)
  expect(saved).toEqual(before)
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

test("JSON decoding failures keep cached listings and files while invalid definitions are skipped", async () => {
  const client = new QueryClient()
  const malformed = {
    ...response(null),
    json: async () => {
      throw new SyntaxError("Invalid Store JSON.")
    },
  }
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(malformed)
    .mockResolvedValueOnce(
      response([...list, { type: "file", name: "new.json" }]),
    )
    .mockResolvedValueOnce(malformed)
    .mockResolvedValueOnce(response({ ...definition, id: "new" }))
    .mockResolvedValueOnce(response(list))
    .mockResolvedValueOnce(response({ invalid: true }))
  const option = { ...presetQueryOptions(source, "42", fetcher), staleTime: 0 }
  const cached = { presets: [definition], errors: [] }
  client.setQueryData(option.queryKey, cached)
  await expect(client.fetchQuery(option)).rejects.toThrow("Invalid Store JSON.")
  expect(client.getQueryData(option.queryKey)).toEqual(cached)
  const partial = await client.fetchQuery(option)
  expect(partial.presets.map((preset) => preset.id)).toEqual(["quality", "new"])
  expect(partial.errors).toEqual(["Invalid Store JSON."])
  expect(await client.fetchQuery(option)).toEqual({ presets: [], errors: [] })
  client.clear()
})

test("preset search keeps store order, app binding, scope and errors while discovery finishes", () => {
  const ready = (name: string, errors: string[] = []) => ({
    isPending: false,
    isFetching: false,
    data: { presets: [{ ...definition, name }], errors },
  })
  const pending = { isPending: true, isFetching: true }
  const queries = [
    ready("Quality"),
    ready("Global quality"),
    ready("Other", ["Offline"]),
    ready("Quality fallback"),
  ]
  const filtered = presetList(
    [second, source],
    "42",
    queries,
    false,
    settings,
    "42",
    "quality",
  )
  expect(filtered.stores.map((store) => store.url)).toEqual([
    second.url,
    source.url,
  ])
  const [first, last] = filtered.stores
  expect(first.game[0].preset).toMatchObject({
    name: "Quality",
    sourceAppid: "42",
  })
  expect(first.global[0].preset).toMatchObject({
    name: "Global quality",
    sourceAppid: "*",
    appid: "42",
  })
  expect(last.game).toEqual([])
  expect(last.global[0].preset.name).toBe("Quality fallback")
  expect(last.errors).toEqual(["Offline"])
  expect(
    presetList(
      [source],
      "42",
      [queries[2], pending],
      false,
      settings,
      "42",
      "quality",
    ).pending,
  ).toBe(true)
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
