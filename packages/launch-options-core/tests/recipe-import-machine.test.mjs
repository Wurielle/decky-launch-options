import assert from "node:assert/strict"
import test from "node:test"
import {
  defaultEnvironmentVariableMerges,
  launchOptionFactory,
} from "../src/shared.ts"
import { recipeImportMachine, connect } from "../src/machines/recipe-import.ts"
import { setup, profileKey } from "./core-fixture.mjs"
import { startMachine, settle } from "./machine-fixture.mjs"

const option = {
  id: "overlay",
  name: "Overlay",
  on: 'MANGOHUD_CONFIG="cpu_temp"',
}
const rule = { id: "mangohud-config", name: "MANGOHUD_CONFIG", delimiter: "," }
const recipe = {
  name: "Example recipe",
  launchOptions: [option],
  environmentVariableMerges: [rule],
}

async function start(t, data = {}) {
  const fixture = setup(t)
  fixture.platform.data = data
  await fixture.settings.load()
  const notifications = []
  const machine = startMachine(t, recipeImportMachine, connect, {
    settings: fixture.settings,
    onNotify: (notification) => notifications.push(notification),
  })
  return { ...fixture, ...machine, notifications }
}

test("an initial recipe only closes its host on review cancellation or successful import", async (t) => {
  const { settings } = setup(t)
  await settings.load()
  const callbacks = []
  const { api } = startMachine(t, recipeImportMachine, connect, {
    settings,
    initialRecipe: recipe,
    onSubmit: () => callbacks.push("submitted"),
    onCancel: () => callbacks.push("cancelled"),
  })
  assert.equal(api().state, "reviewing")
  assert.equal(api().launchOptions[0].id, option.id)
  api().requestAddAllWithoutReview()
  await settle()
  api().cancel()
  await settle()
  assert.deepEqual(callbacks, [])
  api().cancel()
  await settle()
  assert.deepEqual(callbacks, ["cancelled"])
  assert.deepEqual(api().launchOptions, [])
  api().open([option])
  await settle()
  api().submit()
  await settle()
  assert.deepEqual(callbacks, ["cancelled", "submitted"])
  assert.deepEqual(api().launchOptions, [])
})

test("a previous review cannot submit or close a replacement preview", async (t) => {
  const { api, events } = await start(t)
  api().open(recipe)
  await settle()
  const stale = api()
  stale.cancel()
  api().open([{ id: "replacement" }])
  await settle()
  stale.submit()
  stale.cancel()
  await settle()
  assert.deepEqual(events, [])
  assert.equal(api().state, "reviewing")
  assert.equal(api().launchOptions[0].id, "replacement")
})

test("an earlier skip-review dialog cannot approve a replacement recipe", async (t) => {
  const { api, events } = await start(t)
  api().open(recipe)
  api().requestAddAllWithoutReview()
  await settle()
  const stale = api()
  stale.cancel()
  await settle()
  api().cancel()
  api().open([{ id: "replacement", name: "Replacement" }])
  api().requestAddAllWithoutReview()
  await settle()
  stale.confirm()
  stale.cancel()
  await settle()
  assert.deepEqual(events, [])
  assert.equal(api().state, "confirmingSkipReview")
  api().confirm()
  await settle()
  assert.deepEqual(events, ["save"])
})

test("review sorts both lists, generates stable IDs and saves the preview in one write", async (t) => {
  const { api, platform, events, notifications } = await start(t)
  assert.equal(api().state, "closed")
  api().open({
    launchOptions: [
      option,
      { name: "Antialiasing", off: "--off", extra: true },
    ],
    environmentVariableMerges: [rule, { name: "FLAGS", delimiter: "" }],
  })
  await settle()
  const view = api()
  assert.equal(view.state, "reviewing")
  assert.equal(view.canSubmit, true)
  assert.equal(view.pendingConfirmation, null)
  assert.equal(
    view.importItems,
    "launch options and environment variable merges",
  )
  assert.deepEqual(
    view.launchOptions.map((item) => item.name),
    ["Antialiasing", "Overlay"],
  )
  assert.equal(view.launchOptions[1].on, option.on)
  assert.equal(view.launchOptions[0].off, "--off")
  assert.ok(view.launchOptions[0].id)
  assert.ok(!("extra" in view.launchOptions[0]))
  const [flags, merge] = view.environmentVariableMerges
  assert.deepEqual(merge, rule)
  assert.equal(flags.name, "FLAGS")
  assert.equal(flags.delimiter, "")
  assert.ok(flags.id)
  assert.deepEqual(events, [])
  view.submit()
  await settle()
  assert.deepEqual(events, ["save"])
  assert.equal(api().state, "closed")
  assert.deepEqual(api().launchOptions, [])
  assert.deepEqual(api().environmentVariableMerges, [])
  assert.deepEqual(platform.data.environmentVariableMerges, [
    flags,
    ...defaultEnvironmentVariableMerges,
  ])
  assert.deepEqual(
    platform.data.launchOptions,
    [...view.launchOptions].reverse(),
  )
  assert.deepEqual(notifications, [
    {
      tone: "success",
      title: "Recipe imported",
      body: "The recipe has been imported.",
    },
  ])
})

test("skip review requires explicit confirmation and both cancellation paths are safe", async (t) => {
  const { api, send, events, notifications } = await start(t)
  await send({
    type: "OPEN",
    recipe: { ...recipe, launchOptions: [{ ...option, enableGlobally: true }] },
  })
  api().confirm()
  api().requestAddAllWithoutReview()
  await settle()
  assert.equal(api().state, "confirmingSkipReview")
  assert.equal(api().hasGlobalOptions, true)
  assert.deepEqual(api().pendingConfirmation, {
    type: "skipReview",
    title: "Add entire recipe?",
    description:
      "Malicious launch options can execute unwanted commands or modify files when an application starts. Globally enabled launch options run for all applications. Environment variable merges affect how environment variables combine across active launch options. Only continue without reviewing the launch options and environment variable merges if you trust the source.",
  })
  api().submit()
  api().cancel()
  await settle()
  assert.equal(api().state, "reviewing")
  assert.equal(api().pendingConfirmation, null)
  api().cancel()
  api().confirm()
  await settle()
  assert.equal(api().state, "closed")
  assert.deepEqual(events, [])
  assert.deepEqual(notifications, [])
})

test("unreviewed import stays busy until both lists are persisted and ignores double submits", async (t) => {
  const { api, platform, events, notifications } = await start(t)
  const { promise, resolve } = Promise.withResolvers()
  const save = platform.saveSettings.bind(platform)
  platform.saveSettings = async (data) => {
    await promise
    await save(data)
  }
  const custom = { id: "custom", name: "EXAMPLE_CONFIG", delimiter: "::" }
  const input = {
    ...recipe,
    name: "Overlay pack",
    environmentVariableMerges: [custom],
  }
  api().open(input)
  api().requestAddAllWithoutReview()
  await settle()
  assert.doesNotMatch(api().warning, /Globally enabled/)
  assert.deepEqual(events, [])
  api().confirm()
  api().confirm()
  api().submit()
  api().cancel()
  await settle()
  assert.equal(api().state, "importing")
  assert.equal(api().canSubmit, false)
  assert.equal(api().pendingConfirmation, null)
  assert.deepEqual(notifications, [])
  input.name = "Changed while saving"
  resolve()
  await settle()
  assert.equal(api().state, "closed")
  assert.deepEqual(events, ["save"])
  assert.deepEqual(notifications, [
    {
      tone: "success",
      title: "Recipe imported",
      body: "Overlay pack recipe has been imported.",
    },
  ])
  assert.equal(platform.data.launchOptions[0].id, option.id)
  assert.deepEqual(platform.data.environmentVariableMerges[0], custom)
})

test("reimport updates by ID without resetting profile or global choices and unrelated rules", async (t) => {
  const profiles = {
    [profileKey]: {
      state: { overlay: false },
      originalLaunchOptions: "original",
    },
  }
  const { api, platform } = await start(t, {
    profiles,
    launchOptions: [launchOptionFactory({ ...option, enableGlobally: true })],
  })
  for (let i = 0; i < 2; i++) {
    api().open({
      ...recipe,
      environmentVariableMerges: [{ ...rule, delimiter: ";" }],
    })
    await settle()
    assert.equal(api().launchOptions[0].enableGlobally, true)
    assert.match(api().warning, /Globally enabled/)
    api().submit()
    await settle()
  }
  assert.equal(platform.data.launchOptions.length, 1)
  assert.equal(platform.data.launchOptions[0].enableGlobally, true)
  assert.deepEqual(platform.data.profiles, profiles)
  assert.deepEqual(
    platform.data.environmentVariableMerges,
    defaultEnvironmentVariableMerges.map((merge) =>
      merge.id === rule.id ? { ...merge, delimiter: ";" } : merge,
    ),
  )
})

for (const [label, input, title, body] of [
  [
    "legacy array",
    [option],
    "Launch option imported",
    "Overlay has been imported.",
  ],
  [
    "blank option name",
    [{ id: "blank", name: " " }],
    "Launch option imported",
    "The launch option has been imported.",
  ],
  [
    "multiple options",
    [option, { id: "extra", name: "Extra" }],
    "Launch options imported",
    "2 launch options have been imported.",
  ],
  [
    "omitted merges",
    { name: "Graphics", launchOptions: [option] },
    "Recipe imported",
    "Graphics recipe has been imported.",
  ],
  [
    "empty merges",
    { launchOptions: [option], environmentVariableMerges: [] },
    "Recipe imported",
    "The recipe has been imported.",
  ],
]) {
  test(`options only (${label}) preserve merge rules`, async (t) => {
    const { api, platform, notifications } = await start(t)
    api().open(input)
    api().requestAddAllWithoutReview()
    await settle()
    assert.equal(api().importItems, "launch options")
    assert.equal(api().pendingConfirmation.title, "Add all launch options?")
    assert.match(api().warning, /Malicious launch options/)
    assert.doesNotMatch(
      api().warning,
      /Globally enabled|environment variable merges/i,
    )
    api().confirm()
    await settle()
    assert.deepEqual(notifications, [{ tone: "success", title, body }])
    assert.deepEqual(
      platform.data.launchOptions.map((item) => item.id).sort(),
      (input.launchOptions ?? input).map((item) => item.id).sort(),
    )
    assert.deepEqual(
      platform.data.environmentVariableMerges,
      defaultEnvironmentVariableMerges,
    )
  })
}

for (const launchOptions of [undefined, []]) {
  test(`merge-only recipes with ${launchOptions ? "empty" : "omitted"} options preserve existing options`, async (t) => {
    const before = [launchOptionFactory(option)]
    const { api, platform, notifications } = await start(t, {
      launchOptions: before,
      environmentVariableMerges: [],
    })
    api().open({ ...recipe, name: "Merge rules", launchOptions })
    api().requestAddAllWithoutReview()
    await settle()
    assert.equal(api().importItems, "environment variable merges")
    assert.equal(
      api().pendingConfirmation.title,
      "Add all environment variable merges?",
    )
    assert.doesNotMatch(
      api().warning,
      /Malicious launch options|Globally enabled/,
    )
    assert.match(api().warning, /Environment variable merges affect/)
    api().confirm()
    await settle()
    assert.deepEqual(platform.data.launchOptions, before)
    assert.deepEqual(platform.data.environmentVariableMerges, [rule])
    assert.deepEqual(notifications, [
      {
        tone: "success",
        title: "Recipe imported",
        body: "Merge rules recipe has been imported.",
      },
    ])
  })
}

test("unloaded settings and empty recipes cannot be submitted", async (t) => {
  const { settings, events } = setup(t)
  const { api } = startMachine(t, recipeImportMachine, connect, { settings })
  api().open(recipe)
  await settle()
  api().submit()
  api().requestAddAllWithoutReview()
  await settle()
  assert.equal(api().loading, true)
  assert.equal(api().canSubmit, false)
  assert.equal(api().state, "reviewing")
  await settings.load()
  assert.equal(api().loading, false)
  assert.equal(api().canSubmit, true)
  api().cancel()
  api().open({})
  await settle()
  api().submit()
  api().requestAddAllWithoutReview()
  await settle()
  assert.equal(api().state, "reviewing")
  assert.equal(api().canSubmit, false)
  assert.deepEqual(events, [])
})

test("a regular review cannot approve a newly inherited global option", async (t) => {
  const { api, settings, platform, events } = await start(t)
  api().open(recipe)
  await settle()
  const stale = api()
  platform.data = {
    ...settings.persisted(),
    launchOptions: [launchOptionFactory({ ...option, enableGlobally: true })],
  }
  await settings.load()
  await settle()
  stale.submit()
  await settle()
  assert.equal(api().state, "reviewing")
  assert.equal(api().hasGlobalOptions, true)
  assert.deepEqual(events, [])
  api().submit()
  await settle()
  assert.equal(api().state, "closed")
})

for (const extra of [{ valueId: "choice" }, { off: "--fallback" }]) {
  test(`warn about default execution for ${Object.keys(extra)[0]}`, async (t) => {
    const { api } = await start(t)
    api().open([{ ...option, ...extra }])
    await settle()
    assert.equal(api().hasGlobalOptions, false)
    assert.match(api().warning, /apps you haven't configured/)
  })
}

test("a queued skip-review confirmation cannot approve a same-turn global change", async (t) => {
  const { api, settings, platform, events } = await start(t, {
    launchOptions: [launchOptionFactory({ ...option, on: "--original" })],
  })
  api().open(recipe)
  api().requestAddAllWithoutReview()
  await settle()
  const dialog = api()
  assert.equal(dialog.hasGlobalOptions, false)
  // The confirmation is queued ahead of the cancellation from the subscription.
  dialog.confirm()
  await settings.update((draft) => {
    draft.launchOptions[0].enableGlobally = true
  })
  await settle()
  assert.equal(api().state, "reviewing")
  assert.deepEqual(events, ["save"])
  assert.equal(platform.data.launchOptions[0].on, "--original")
  api().requestAddAllWithoutReview()
  await settle()
  assert.match(api().pendingConfirmation.description, /Globally enabled/)
  api().confirm()
  await settle()
  assert.equal(platform.data.launchOptions[0].on, option.on)
  assert.equal(api().state, "closed")
})

test("a global choice restored during confirmation must be reviewed again", async (t) => {
  const { api, settings, platform, events } = await start(t)
  api().open(recipe)
  api().requestAddAllWithoutReview()
  await settle()
  const stale = api()
  assert.equal(stale.hasGlobalOptions, false)
  platform.data = {
    ...settings.persisted(),
    launchOptions: [launchOptionFactory({ ...option, enableGlobally: true })],
  }
  await settings.load()
  await settle()
  stale.confirm()
  await settle()
  assert.equal(api().state, "reviewing")
  assert.equal(api().hasGlobalOptions, true)
  assert.deepEqual(events, [])
})

for (const skip of [false, true]) {
  const path = skip ? "skip review" : "regular review"
  const approve = async (api) => {
    if (skip) {
      api().requestAddAllWithoutReview()
      await settle()
      api().confirm()
    } else api().submit()
    await settle()
  }

  test(
    path + " rejects replay after a reviewed global promotion fails",
    async (t) => {
      const { api, settings, platform, events } = await start(t, {
        launchOptions: [launchOptionFactory({ ...option, on: "--before" })],
      })
      const gate = Promise.withResolvers()
      const save = platform.saveSettings
      platform.saveSettings = () => {
        platform.saveSettings = save
        return gate.promise
      }
      const failed = assert.rejects(
        settings.update((d) => {
          d.launchOptions[0].enableGlobally = true
        }),
        /promotion/,
      )
      api().open(recipe)
      await settle()
      assert.equal(api().hasGlobalOptions, true)
      await approve(api)
      gate.reject(Error("promotion failed"))
      await failed
      await settle()
      assert.equal(api().state, "reviewing")
      assert.equal(api().hasGlobalOptions, false)
      assert.equal(platform.data.launchOptions[0].on, "--before")
      assert.deepEqual(events, [])
      await approve(api)
      assert.equal(api().state, "closed")
      assert.equal(platform.data.launchOptions[0].on, option.on)
    },
  )

  test(
    path + " finishes once with a warning when the import was committed",
    async (t) => {
      const { settings, platform } = setup(t)
      await settings.load()
      const notices = [],
        callbacks = []
      const { api } = startMachine(t, recipeImportMachine, connect, {
        settings,
        initialRecipe: [{ ...option, enableGlobally: true }],
        onSubmit: () => callbacks.push("submitted"),
        onCancel: () => callbacks.push("cancelled"),
        onNotify: (n) => notices.push(n),
      })
      platform.saveSettings = async (d) => {
        platform.data = structuredClone(d)
        throw Error("durability failed")
      }
      await approve(api)
      assert.equal(api().state, "closed")
      api().cancel()
      await settle()
      assert.equal(platform.data.launchOptions[0].enableGlobally, true)
      assert.deepEqual(callbacks, ["submitted"])
      assert.equal(notices.length, 1)
      assert.match(notices[0].title, /warning/i)
      assert.match(notices[0].body, /durability failed/)
    },
  )
}

for (const outcome of ["success", "failure", "replacement"]) {
  test(
    "late recipe save reconciles only its own review: " + outcome,
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] })
      const { platform, settings } = setup(t)
      await settings.load()
      const callbacks = []
      const { api } = startMachine(t, recipeImportMachine, connect, {
        settings,
        initialRecipe: recipe,
        onSubmit: () => callbacks.push("submitted"),
        onCancel: () => callbacks.push("cancelled"),
      })
      const gate = Promise.withResolvers()
      platform.saveSettings = async (d) => {
        await gate.promise
        platform.data = structuredClone(d)
      }
      api().submit()
      await settle()
      t.mock.timers.tick(5000)
      await settle()
      assert.equal(api().canSubmit, false)
      if (outcome === "replacement") {
        api().cancel()
        api().open([{ id: "replacement" }])
        await settle()
      }
      if (outcome === "failure") gate.reject(Error("save failed"))
      else gate.resolve()
      await settle()
      if (outcome === "success") {
        assert.equal(api().state, "closed")
        assert.deepEqual(callbacks, ["submitted"])
        assert.equal(platform.data.launchOptions[0].id, option.id)
      } else {
        assert.equal(api().canSubmit, true)
        assert.deepEqual(callbacks, outcome === "failure" ? [] : ["cancelled"])
        assert.equal(
          api().launchOptions[0].id,
          outcome === "failure" ? option.id : "replacement",
        )
      }
    },
  )
}

test(
  "a provider refresh during an issued save protects an external restore from a queued import",
  { timeout: 2000 },
  async (t) => {
    const { platform, settings, api, events, notifications } = await start(t, {
      launchOptions: [{ id: "original" }],
    })
    // Decky has no file watcher. Opening another root calls load().
    const gate = Promise.withResolvers()
    const save = platform.saveSettings.bind(platform)
    platform.saveSettings = async (data) => {
      platform.saveSettings = save
      await gate.promise
      await save(data)
    }
    settings.actions.setAppOriginalLaunchOptions("7", "old")
    const stale = assert.rejects(settings.flush(), /changed externally/)
    await settle()
    platform.data = { launchOptions: [{ id: "restored" }] }
    const confirmed = settings.persisted()
    assert.equal(await settings.load(), confirmed)
    assert.equal(settings.persisted(), confirmed)
    assert.equal(settings.store.state.profiles[7].originalLaunchOptions, "old")
    api().open(recipe)
    await settle()
    api().submit()
    await settle()
    assert.equal(api().state, "importing")
    gate.resolve()
    await stale
    await settle()
    assert.equal(api().state, "reviewing")
    assert.equal(notifications.at(-1).tone, "error")
    assert.deepEqual(
      platform.data.launchOptions.map(({ id }) => id),
      ["restored"],
    )
    assert.deepEqual(settings.store.state, platform.data)
    assert.deepEqual(events, ["save", "save"])
  },
)

for (const outcome of ["committed", "rejected", "replacement"]) {
  test(
    `an import stays unconfirmed across a verification outage (${outcome})`,
    { timeout: 2000 },
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] })
      const { settings, platform, events } = setup(t)
      await settings.load()
      const callbacks = [],
        notices = []
      const { api } = startMachine(t, recipeImportMachine, connect, {
        settings,
        initialRecipe: recipe,
        onSubmit: () => callbacks.push("submitted"),
        onCancel: () => callbacks.push("cancelled"),
        onNotify: (n) => notices.push(n.tone),
      })
      const gate = Promise.withResolvers()
      const save = platform.saveSettings.bind(platform)
      platform.saveSettings = async (data) => {
        await gate.promise
        await save(data)
      }
      api().submit()
      await settle()
      t.mock.timers.tick(5000)
      await settle()
      const load = platform.loadSettings
      platform.loadSettings = async () => {
        throw Error("offline")
      }
      if (outcome === "rejected") gate.reject(Error("refused"))
      else gate.resolve()
      await settle()
      assert.equal(api().state, "awaitingSave")
      assert.equal(api().canSubmit, false)
      assert.deepEqual(notices, ["info"])
      api().submit()
      if (outcome === "replacement") {
        api().cancel()
        api().open([{ id: "replacement" }])
      }
      await settle()
      platform.loadSettings = load
      await settings.load()
      await settings.whenWriteSettled()
      await settle()
      if (outcome === "committed") {
        assert.equal(api().state, "closed")
        assert.deepEqual(notices, ["info", "success"])
        assert.deepEqual(callbacks, ["submitted"])
        assert.equal(platform.data.environmentVariableMerges[0].id, rule.id)
      } else {
        assert.equal(api().state, "reviewing")
        assert.equal(api().canSubmit, true)
        const replaced = outcome === "replacement"
        assert.equal(
          api().launchOptions[0].id,
          replaced ? "replacement" : option.id,
        )
        assert.deepEqual(callbacks, replaced ? ["cancelled"] : [])
        assert.deepEqual(notices, replaced ? ["info"] : ["info", "error"])
      }
      assert.deepEqual(events, outcome === "rejected" ? [] : ["save"])
    },
  )
}

test("a later edit queued by a settings listener cannot mask an import failure", async (t) => {
  const { api, settings, platform, notifications } = await start(t)
  const save = platform.saveSettings
  platform.saveSettings = async () => {
    platform.saveSettings = save
    throw Error("import failed")
  }
  const unsubscribe = settings.store.subscribe(() => {
    unsubscribe()
    settings.actions.setAppOriginalLaunchOptions(profileKey, "--later")
  })
  api().open(recipe)
  await settle()
  api().submit()
  await settle()
  assert.equal(api().state, "reviewing")
  assert.equal(notifications[0].tone, "error")
  assert.deepEqual(platform.data.launchOptions, [])
  assert.equal(
    platform.data.profiles[profileKey].originalLaunchOptions,
    "--later",
  )
})

test("a failed save returns to the same preview for retry and reports the error", async (t) => {
  const { api, settings, platform, notifications } = await start(t)
  const save = platform.saveSettings
  platform.saveSettings = async () => {
    throw Error("offline")
  }
  api().open([{ name: "Example" }])
  await settle()
  const id = api().launchOptions[0].id
  api().submit()
  await settle()
  assert.equal(api().state, "reviewing")
  assert.equal(api().launchOptions[0].id, id)
  assert.deepEqual(settings.store.state.launchOptions, [])
  assert.equal(notifications[0].tone, "error")
  assert.match(notifications[0].body, /offline/)
  platform.saveSettings = save
  api().submit()
  await settle()
  assert.equal(api().state, "closed")
  assert.equal(platform.data.launchOptions[0].id, id)
})

test("raw command fields cannot break the review or publish invalid settings", async (t) => {
  const { api, settings, notifications } = await start(t)
  for (const command of [123, false, null, {}, []]) {
    for (const field of ["on", "off"]) {
      api().open([{ ...option, [field]: command }])
      await settle()
      assert.equal(api().launchOptions[0][field], "")
      api().submit()
      await settle()
      assert.equal(api().state, "reviewing")
      assert.equal(notifications.at(-1)?.title, "Recipe import failed")
      assert.deepEqual(settings.persisted().launchOptions, [])
      api().cancel()
      await settle()
    }
  }
})
