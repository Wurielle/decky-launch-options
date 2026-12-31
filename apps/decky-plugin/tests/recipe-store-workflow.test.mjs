import assert from "node:assert/strict"
import test from "node:test"
import { QueryClient } from "@tanstack/query-core"
import { dataURL, sourceModule } from "./source-module.mjs"
import { setup } from "launch-options-core/testing/core"

const {
  browseRecipes,
  createStoreForm,
  createRecipeStores,
  storeTab,
  recipeForReview,
} = await import(await sourceModule("src/teams/recipe-store/catalog.ts"))
const {
  createPresetController,
  presetCatalogQuery,
  presetList,
  presetQueries,
} = await import(await sourceModule("src/teams/app-presets/workflow.ts"))
const { createPresetActions } = await import(
  await sourceModule("src/teams/app-presets/actions.ts")
)

const appId = "123"
const profileKey = "library:" + appId
const url = "https://example.test/store.json"
const store = {
  name: "Store",
  description: "Tools",
  type: "github",
  github: { repository: "example/tools", branch: "main" },
}
const recipe = {
  id: "renderer",
  name: "Renderer",
  launchOptions: [{ id: "fast", name: "Fast", on: "--fast" }],
}
const definition = {
  id: "game",
  name: "Performance",
  author: "example",
  notes: [],
  description: "",
  launchOptions: [{ recipeId: recipe.id, launchOptionId: "fast" }],
}
const response = (data) => ({ ok: true, status: 200, json: async () => data })
const source = { url, store }
function catalog(fetcher) {
  const data = new Map()
  const stores = createRecipeStores(fetcher, () => ({
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  }))
  const notices = []
  const notify = (notice) => notices.push(notice)
  const add = (target = url, signal = new AbortController().signal) =>
    stores.add(target, signal, notify)
  return { stores, add, notices, notify }
}

test("store download validates URL, response and schema before storage and honors cancellation", async () => {
  const gate = Promise.withResolvers()
  const results = [{ ok: false, status: 404 }, response({}), gate.promise]
  const { stores, add, notices } = catalog(async () => results.shift())
  const original = stores.read()
  await assert.rejects(add("file:///store.json"), /HTTP or HTTPS/)
  await assert.rejects(add(), /HTTP 404/)
  await assert.rejects(add(), /Invalid store schema/)
  const request = new AbortController()
  const pending = add(url, request.signal)
  request.abort()
  gate.resolve(response(store))
  await assert.rejects(pending, { name: "AbortError" })
  assert.deepEqual(stores.read(), original)
  assert.deepEqual(notices, [])
})

test("store form handles paste errors, retries and disallows double submit or late callbacks", async () => {
  const gate = Promise.withResolvers()
  let calls = 0
  const { stores, add, notices } = catalog(async () => {
    calls++
    return gate.promise
  })
  const busy = [],
    errors = [],
    targets = []
  let added = 0
  const form = createStoreForm({
    add,
    onAdded: () => added++,
    onUrl: (value) => targets.push(value),
    onError: (error) => errors.push(error),
    onBusy: (value) => busy.push(value),
  })
  const dispose = form.attach()
  await form.paste(async () => "  ")
  assert.equal(errors.at(-1), "Clipboard is empty.")
  await form.paste(async () => " " + url + " ")
  assert.deepEqual(targets, [url])
  await form.add("ftp://example.test")
  assert.match(errors.at(-1), /HTTP or HTTPS/)
  const pending = form.add(url)
  await form.add(url)
  assert.equal(calls, 1)
  assert.equal(busy.at(-1), "add")
  dispose()
  gate.resolve(response(store))
  await pending
  assert.equal(stores.read().stores.length, 1)
  assert.deepEqual(notices, [])
  assert.equal(added, 0)
  const close = form.attach()
  await form.add(url)
  assert.equal(added, 1)
  assert.equal(busy.at(-1), null)
  assert.equal(notices[0].title, "Store added")
  close()
})

test("metadata validation preserves the saved store and a successful retry keeps its position", async () => {
  const updated = { ...store, name: "Updated" }
  const results = [
    response(store),
    response({ name: "Broken" }),
    response(updated),
  ]
  const { stores, add, notify, notices } = catalog(async () => results.shift())
  let list, error
  const manager = stores.manage(
    (items) => (list = items),
    (message) => (error = message),
    notify,
  )
  await add()
  manager.move(url, -1)
  await manager.update(url)
  assert.match(error, /Invalid store schema/)
  assert.deepEqual(stores.read().stores[0], source)
  await manager.update(url)
  assert.equal(error, "")
  assert.deepEqual(list[0], { url, store: updated })
  assert.deepEqual(stores.read().stores, list)
  assert.deepEqual(
    notices.map((item) => item.title),
    ["Store added", "Store metadata updated"],
  )
  manager.dispose()
})

test("metadata updates cannot overwrite a removed and re-added store or report success after disposal", async () => {
  const late = Promise.withResolvers()
  const unmounted = Promise.withResolvers()
  const results = [
    response(store),
    late.promise,
    response({ ...store, name: "Replacement" }),
    unmounted.promise,
  ]
  const { stores, add, notify, notices } = catalog(async (target) => {
    assert.equal(target, url)
    return results.shift()
  })
  let list, error
  const manager = stores.manage(
    (items) => (list = items),
    (message) => (error = message),
    notify,
  )
  await add("  " + url + " ")
  manager.refresh()
  assert.equal(list.length, 2)
  manager.move(url, -1)
  assert.equal(storeTab(list), "store:" + url)
  assert.equal(storeTab(list, "stores"), "stores")
  const update = manager.update(url)
  await manager.update(url)
  manager.remove(url)
  assert.equal(list.length, 1)
  await add()
  late.resolve(response({ ...store, name: "Old" }))
  await update
  const last = manager.update(url)
  manager.dispose()
  unmounted.resolve(response(store))
  await last
  assert.equal(stores.read().stores.at(-1).store.name, "Replacement")
  assert.deepEqual(
    notices.map((item) => item.title),
    ["Store added", "Store added"],
  )
  assert.equal(error, "")
})

function platformBoundary(platform) {
  return {
    "../../utils/recipe-environment.ts": dataURL(
      `export const deckyRecipePlatform = ${JSON.stringify(platform)}`,
    ),
  }
}

test("cached catalogs, search and review require the Decky host and the matching OS", async (t) => {
  const client = new QueryClient()
  t.after(() => client.clear())
  const linux = { ...recipe, environments: ["linux", "decky"] }
  const windows = { ...recipe, environments: ["windows", "decky", "2nd-host"] }
  const legacy = { name: "Legacy", launchOptions: [] }
  const entries = [
    { ...recipe, environments: ["linux"] },
    { ...recipe, environments: ["decky"] },
    { ...recipe, id: undefined, environments: ["windows"] },
    { ...recipe, environments: ["decky", "linux", "windows", false] },
    linux,
    windows,
    legacy,
  ]
  for (const [platform, allowed] of [
    ["linux", linux],
    ["windows", windows],
    [undefined, undefined],
  ]) {
    const boundary = platformBoundary(platform)
    const { browseRecipes, recipeForReview } = await import(
      await sourceModule("src/teams/recipe-store/catalog.ts", boundary)
    )
    const { prepareRecipeImport } = await import(
      await sourceModule("src/teams/app-presets/model.ts", boundary)
    )
    const browse = browseRecipes(store, async () => response(entries), "render")
    const raw = await client.fetchQuery(browse)
    assert.deepEqual(raw, allowed ? [allowed, legacy] : [legacy])
    assert.deepEqual(browse.select(entries), allowed ? [allowed] : [])
    for (const item of entries) {
      if (item === legacy || item === allowed) continue
      assert.equal(recipeForReview(item, store, url), undefined)
      assert.throws(() => prepareRecipeImport(item, source))
    }
  }
})

test("browser and preset recovery share a Decky catalog independent of search", async (t) => {
  const client = new QueryClient()
  t.after(() => client.clear())
  let calls = 0
  const fetcher = async (target) => {
    calls++
    assert.match(target, /recipes\.json\?_=\d+/)
    return response([
      { ...recipe, name: "Alpha Desktop", environments: ["linux"] },
      recipe,
      { name: "Alpha", launchOptions: [] },
      null,
      recipe,
    ])
  }
  const browse = browseRecipes(store, fetcher, " ALp ")
  const recovery = presetCatalogQuery(
    { ...definition, store: source, appid: appId },
    { launchOptions: [] },
    fetcher,
  )
  assert.equal(recovery.enabled, true)
  const raw = await client.fetchQuery(browse)
  assert.deepEqual(
    browse.select(raw).map((item) => item.name),
    ["Alpha"],
  )
  assert.deepEqual(
    (await client.fetchQuery(recovery)).map((item) => item.name),
    ["Renderer", "Alpha"],
  )
  assert.equal(calls, 1)
  assert.equal(
    recipeForReview(raw[0], store, url).launchOptions[0].source.recipeId,
    recipe.id,
  )
  const signal = AbortSignal.abort()
  await assert.rejects(browse.queryFn({ signal }), { name: "AbortError" })
  assert.equal(calls, 1)
})

const tick = () => new Promise((resolve) => setImmediate(resolve))

test("canceled discovery leaves a catalog slot without releasing pending host requests", async (t) => {
  const client = new QueryClient()
  const gate = Promise.withResolvers()
  const catalogGate = Promise.withResolvers()
  t.after(() => {
    gate.resolve()
    catalogGate.resolve()
    client.clear()
  })
  let active = 0,
    peak = 0,
    downloads = 0,
    parsed = 0
  const fetcher = async (target) => {
    active++
    peak = Math.max(peak, active)
    try {
      if (target.includes("recipes.json")) {
        downloads++
        await catalogGate.promise
        return response([recipe])
      }
      await gate.promise
      return {
        ok: true,
        json: async () => {
          parsed++
          return []
        },
      }
    } finally {
      active--
    }
  }
  const discovery = ["1", "2", "3", "4"].map((id) =>
    client
      .fetchQuery(presetQueries([source], id, fetcher, false)[0])
      .catch(() => {}),
  )
  await tick()
  await client.cancelQueries({ queryKey: ["app-presets"] })
  await Promise.all(discovery)
  const other = {
    ...store,
    github: { ...store.github, repository: "example/other" },
  }
  const cold = client.fetchQuery(browseRecipes(other, fetcher, ""))
  const queued = client.fetchQuery(browseRecipes(store, fetcher, ""))
  await tick()
  assert.equal(downloads, 1)
  assert.equal(active, 4)
  catalogGate.resolve()
  assert.equal((await cold)[0].id, recipe.id)
  assert.equal((await queued)[0].id, recipe.id)
  assert.equal(active, 3)
  assert.equal(peak, 4)
  gate.resolve()
  await tick()
  assert.equal(active, 0)
  assert.equal(parsed, 0)
})

test("catalog timeout enables retry and discards a late host response", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const client = new QueryClient()
  const late = Promise.withResolvers()
  t.after(() => client.clear())
  let calls = 0,
    parsed = 0
  const query = browseRecipes(
    store,
    async () => (++calls === 1 ? late.promise : response([recipe])),
    "",
  )
  const pending = assert.rejects(
    client.fetchQuery(query),
    /timed out.*try again/i,
  )
  await tick()
  t.mock.timers.tick(30_000)
  await tick()
  assert.equal(client.getQueryState(query.queryKey).fetchStatus, "idle")
  await pending
  const fresh = await client.fetchQuery(query)
  assert.equal(fresh[0].id, recipe.id)
  late.resolve({
    ok: true,
    json: async () => {
      parsed++
      return []
    },
  })
  await tick()
  assert.equal(parsed, 0)
  assert.equal(client.getQueryData(query.queryKey), fresh)
})

test("queued catalogs time out without starting abandoned downloads or exceeding the host limit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const gate = Promise.withResolvers()
  let calls = 0
  const query = browseRecipes(
    store,
    async () => {
      calls++
      await gate.promise
      return response([recipe])
    },
    "",
  )
  const request = () => query.queryFn({ signal: new AbortController().signal })
  const pending = Array.from({ length: 5 }, () =>
    assert.rejects(request(), /timed out/),
  )
  await tick()
  assert.equal(calls, 4)
  t.mock.timers.tick(15_000)
  await Promise.all(pending)
  const retry = request()
  await tick()
  assert.equal(calls, 4)
  gate.resolve()
  assert.equal((await retry)[0].id, recipe.id)
  assert.equal(calls, 5)
})

async function dialog(t, controllerFactory = createPresetController) {
  const { settings, store, events } = setup(t)
  await settings.load()
  const options = presetQueries([source], appId, assert.fail, true)
  assert.deepEqual(
    options.map((item) => item.enabled),
    [false, false],
  )
  const list = () =>
    presetList(
      [source],
      appId,
      [
        { data: { presets: [definition], errors: [] } },
        { data: { presets: [], errors: [] } },
      ],
      false,
      settings.store.state,
      profileKey,
    )
  const preset = list().stores[0].game[0].preset
  const busy = [],
    errors = [],
    notices = []
  let closes = 0
  const controller = controllerFactory(
    (value) => busy.push(value),
    (error) => errors.push(error),
  )
  const parent = new AbortController()
  const dispose = controller.attach(parent.signal)
  t.after(dispose)
  const actions = createPresetActions(settings.update, store)
  const connect = (review, recipes = [recipe], target = preset) =>
    controller.connect(
      target,
      {
        ...actions,
        settings: settings.store.state,
        loading: false,
        onNotify: (item) => notices.push(item),
      },
      recipes,
      review,
      () => closes++,
    )
  return {
    events,
    settings,
    connect,
    busy,
    errors,
    notices,
    parent,
    preset,
    list,
    closes: () => closes,
  }
}

for (const platform of ["windows", "linux"]) {
  test(`Decky on ${platform} ignores other OS previews and keeps installed choices`, async (t) => {
    const { createPresetController } = await import(
      await sourceModule(
        "src/teams/app-presets/workflow.ts",
        platformBoundary(platform),
      )
    )
    const { connect, settings, events } = await dialog(
      t,
      createPresetController,
    )
    const other = platform === "windows" ? "linux" : "windows"
    const hidden = { ...recipe, environments: [other, "decky"] }
    const missing = connect(assert.fail, [hidden])
    assert.equal(missing.items[0].option, undefined)
    assert.deepEqual(missing.missingRecipes, [])
    assert.deepEqual(missing.unavailableRecipeIds, [recipe.id])
    await missing.review(hidden)
    assert.deepEqual(events, [])

    const supported = { ...recipe, environments: [platform, "decky"] }
    const ready = connect(
      async (prepared, { save }) => {
        assert.deepEqual(prepared.environments, [platform, "decky"])
        await save(prepared.launchOptions, [])
        return true
      },
      [supported],
    )
    await ready.review(supported)
    const installed = connect(assert.fail, [hidden])
    assert.equal(installed.hasMissing, false)
    assert.deepEqual(installed.unavailableRecipeIds, [])
    await installed.apply()
    assert.deepEqual(events, ["save", "save"])
    assert.equal(
      settings.actions.getAppLaunchOptionState(profileKey, "fast"),
      true,
    )
  })
}

test("headless preset review locks out concurrent apply, saves the reviewed recipe and applies once", async (t) => {
  const { events, settings, connect, busy, errors, notices, closes, list } =
    await dialog(t)
  const gate = Promise.withResolvers()
  const api = connect(async (prepared, { save }) => {
    assert.equal(prepared.launchOptions[0].source.recipeId, recipe.id)
    await gate.promise
    await save(prepared.launchOptions, [])
    return true
  })
  assert.equal(api.hasMissing, true)
  assert.equal(api.validationError, "")
  assert.equal(api.items[0].option.name, "Fast")
  const pending = api.review(api.missingRecipes[0])
  await connect(assert.fail).apply()
  assert.deepEqual(events, [])
  gate.resolve()
  await pending
  assert.deepEqual(busy, [true, false])
  assert.equal(
    settings.actions.getAppLaunchOptionState(profileKey, "fast"),
    false,
  )
  const ready = connect(assert.fail)
  assert.equal(ready.hasMissing, false)
  await Promise.all([ready.apply(), ready.apply()])
  assert.deepEqual(events, ["save", "save"])
  assert.deepEqual(errors, ["", ""])
  assert.equal(closes(), 1)
  assert.equal(notices[0].body, "1 launch option applied")
  assert.equal(list().stores[0].game[0].selected, true)
  assert.equal(settings.actions.getAppLaunchOptionState("other", "fast"), false)
})

test("parent cancellation invalidates captured review saves and apply callbacks", async (t) => {
  const { connect, parent, events, notices, closes } = await dialog(t)
  const gate = Promise.withResolvers()
  const api = connect(async (prepared, { save, signal }) => {
    await gate.promise
    assert.equal(signal.aborted, true)
    await save(prepared.launchOptions, [])
    return false
  })
  const pending = api.review(recipe)
  parent.abort()
  gate.resolve()
  await pending
  await api.apply()
  assert.deepEqual(events, [])
  assert.deepEqual(notices, [])
  assert.equal(closes(), 0)
})

test("conflicting preview choices disable review and subset application before persistence", async (t) => {
  const { connect, preset, events } = await dialog(t)
  const conflicting = {
    ...recipe,
    launchOptions: ["fast", "slow"].map((id) => ({ id, valueId: "speed" })),
  }
  const api = connect(assert.fail, [conflicting], {
    ...preset,
    launchOptions: [
      ...preset.launchOptions,
      { recipeId: recipe.id, launchOptionId: "slow" },
    ],
  })
  assert.equal(api.disabled, true)
  assert.match(api.validationError, /Conflicting preset choices for speed/)
  await api.review(conflicting)
  await api.apply()
  assert.deepEqual(events, [])
})
