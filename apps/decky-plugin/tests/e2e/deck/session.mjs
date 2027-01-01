// Executed inside Steam's SharedJSContext, in a detached React tree.
// Steam fields, clipboard, picker and preferences belong only to this session.
export async function exercise(bundle, rpc) {
  const R = SP_REACT,
    h = R.createElement,
    flush = SP_REACTDOM.flushSync
  const doc = DFL.findSP().document
  const box = doc.createElement("div")
  const errors = [],
    notes = [],
    dialogs = [],
    picks = []
  const fail = (e) => errors.push(String(e.stack || e))
  const client = DFL.findModule((x) => typeof x?.createRoot === "function")
  const root = client.createRoot(box, {
    onUncaughtError: fail,
    onCaughtError: fail,
  })
  const delay = (ms) => new Promise((r) => setTimeout(r, ms))
  const assert = (ok, label) => {
    if (!ok) throw Error(label)
  }
  async function wait(fn, label) {
    for (let i = 0; i < 130; i++) {
      if (errors.length) throw Error(errors[0])
      if (fn()) return
      await delay(40)
    }
    throw Error(
      "Timeout: " +
        label +
        " / " +
        box.textContent.slice(0, 320) +
        " / " +
        notes.slice(-3).join(", "),
    )
  }
  const check = (label) => rpc("check", label)
  const portal = "400",
    hollow = "367520",
    marker = "DLO_QA=portal %command%",
    edited = 'DLO_QA="édition 2" %command%'
  const fields = { [portal]: marker, [hollow]: "" }
  const listeners = new Map()
  const apps = {
    RegisterForAppDetails(id, cb) {
      assert(Object.hasOwn(fields, id), "Unexpected game")
      listeners.set(cb, String(id))
      cb({ strLaunchOptions: fields[id] })
      return {
        unregister() {
          listeners.delete(cb)
        },
      }
    },
    SetAppLaunchOptions(id, value) {
      assert(Object.hasOwn(fields, id), "Unexpected Steam write")
      fields[id] = value
      for (const [cb, game] of [...listeners])
        if (game === String(id)) cb({ strLaunchOptions: value })
    },
  }
  let clipboard, menu
  const host = Object.assign(new EventTarget(), {
    document,
    setTimeout: setTimeout.bind(window),
    clearTimeout: clearTimeout.bind(window),
    requestAnimationFrame: requestAnimationFrame.bind(window),
    cancelAnimationFrame: cancelAnimationFrame.bind(window),
  })
  host.__DECKY_SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED_deckyLoaderAPIInit =
    {
      connect: () => ({
        _version: 2,
        callable:
          (method) =>
          async (...args) => {
            const result = await rpc(method, ...args)
            // This isolated backend has no loginusers.vdf and uses the
            // unscoped API. Do not model a signed-out production account.
            if (method === "get_info" && result.ACTIVE_USER === null) {
              const { ACTIVE_USER, ...legacy } = result
              return legacy
            }
            return result
          },
        toaster: { toast: (n) => notes.push(n.title) },
        openFilePicker: async () => {
          const result = picks.shift()
          if (!result) throw Error("cancel")
          return { realpath: result }
        },
      }),
    }
  const prefs = new Map([
    [
      "decky-launch-options-settings",
      JSON.stringify({
        autoManageLaunchOptions: false,
        autoManageNonSteamLaunchOptions: false,
      }),
    ],
  ])
  const ui = {
    ...DFL,
    showContextMenu(el) {
      menu = el.props.children
      return {
        Hide() {
          menu = null
        },
      }
    },
    showModal(el, _, opts) {
      const modal = {
        el,
        Close() {
          const i = dialogs.indexOf(modal)
          if (i >= 0) dialogs.splice(i, 1)
          opts?.fnOnClose?.()
        },
      }
      dialogs.push(modal)
      return modal
    },
  }
  const controls = {}
  for (const key of [
    "Tabs",
    "ToggleField",
    "TextField",
    "ButtonItem",
    "DialogButton",
  ]) {
    const records = (controls[key] = new Map())
    ui[key] = R.forwardRef((p, ref) => {
      const id = R.useId()
      R.useLayoutEffect(() => {
        records.set(id, p)
        return () => records.delete(id)
      })
      return h(DFL[key], { ...p, ref })
    })
  }
  const props = (k) => [...controls[k].values()]
  const button = (label) =>
    props("ButtonItem").find(
      (b) =>
        b.children === label && b.label !== "Reset launch options selection",
    )
  const toggle = (prefix) =>
    props("ToggleField").find((b) => b.label.startsWith(prefix))
  const actionButtons = (label) =>
    props("DialogButton").filter((b) => b["aria-label"] === label)
  const code = bundle.replace(
    "export { index as default };",
    "const services = createPluginServices(); return {PluginProvider,AppLaunchOptions,services,settingsService:services.settings,preferencesStore:services.preferences};",
  )
  assert(code !== bundle, "Build must retain Rollup export names")
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
  const load = new AsyncFunction(
    "window",
    "SteamClient",
    "localStorage",
    "DFL",
    "navigator",
    code,
  )
  const make = () =>
    load(
      host,
      { Apps: apps },
      {
        getItem: (k) => prefs.get(k) ?? null,
        setItem: (k, v) => prefs.set(k, v),
      },
      ui,
      {
        clipboard: {
          writeText: async (text) => {
            clipboard = text
          },
        },
      },
    )
  let m = await make(),
    key = 0
  // Steam controls require the same React context identity, with a separate cache.
  let providers = new Map(),
    query
  for (const node of [...doc.querySelectorAll("div")].slice(0, 320)) {
    const contexts = new Map()
    for (let f = DFL.getReactInstance(node); f; f = f.return) {
      if (
        f.type?.$$typeof === Symbol.for("react.context") &&
        !contexts.has(f.type)
      )
        contexts.set(f.type, f.memoizedProps?.value)
    }
    if (contexts.size > providers.size) providers = contexts
  }
  query = [...providers.values()].find((v) => v?.getQueryCache)
  assert(query, "Steam query provider unavailable")
  const cache = new query.constructor({
    defaultOptions: { queries: { retry: false } },
  })
  const mount = (el) =>
    flush(() =>
      root.render(
        [...providers].reduce(
          (child, [ctx, val]) =>
            h(ctx, { value: val === query ? cache : val }, child),
          h(m.PluginProvider, { services: m.services, key: ++key }, el),
        ),
      ),
    )
  async function act(fn) {
    flush(() => {
      fn()
    })
    await delay(80)
    await m.settingsService.flush().catch(() => {})
    await delay(70)
    if (errors.length) throw Error(errors[0])
  }
  async function open(appId, tab = "__advanced") {
    mount(h(m.AppLaunchOptions, { appId }))
    await wait(() => props("Tabs").length, "tabs")
    await act(() => props("Tabs")[0].onShowTab(tab))
    await wait(
      () => (tab === "local" ? props("TextField").length : toggle("Disable")),
      tab,
    )
  }
  async function click(label) {
    await wait(() => button(label) && !button(label).disabled, label)
    await act(() => button(label).onClick())
  }
  const overrideInput = () =>
    props("TextField").find(
      (p) => p.placeholder === "/path/to/another/app.extension",
    )
  const type = (val, input = overrideInput()) =>
    act(() => input.onChange({ target: { value: val } }))
  const enable = (value) =>
    act(() => toggle("Enable %command%").onChange(value))
  const browse = () =>
    act(() =>
      props("DialogButton")
        .find((p) => p.children === "Browse")
        .onClick(),
    )
  const profile = async () => (await rpc("get_settings")).profiles[portal]
  try {
    const { COMMAND } = await rpc("get_info")
    await open(portal)
    assert(box.textContent.includes(marker), "Current before Apply")
    await click("Apply")
    await wait(
      () => button("Revert") && fields[portal] === COMMAND,
      "Portal Revert",
    )
    assert(
      box.textContent.includes(marker) && box.textContent.includes(COMMAND),
      "Current and Original after Apply",
    )
    assert(
      JSON.stringify(await rpc("files", portal)) === JSON.stringify([marker]),
      "saved first backup",
    )
    await check("Portal Apply, Current, Original and exact history on disk")

    const choose = async (label, index = 0, row = false) => {
      const b = actionButtons(row ? "Backup actions" : "Backups actions")[index]
      assert(b, "Menu button for " + label)
      b.onClick({ currentTarget: box })
      const entry = menu.find((e) => e.props.children === label)
      assert(entry, "Menu entry " + label)
      await act(entry.props.onSelected)
      assert(menu === null, "Dismissed menu")
    }
    const empty = "No original launch options backups found for this app."
    const rows = () => actionButtons("Backup actions")
    const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
    const files = (id = portal) => rpc("files", id)
    async function show(expected, id = portal) {
      await open(id)
      await choose("Show")
      const modal = dialogs.at(-1)
      assert(
        modal?.el.props.title === "Original launch options backups",
        "Show backups",
      )
      mount(modal.el.props.children)
      await wait(
        () =>
          expected.length
            ? rows().length === expected.length
            : box.textContent.includes(empty),
        "backup count " + expected.length,
      )
      let pos = 0
      for (const text of expected) {
        const idx = box.textContent.indexOf(text, pos)
        assert(idx >= 0, "Exact backup text newest first")
        pos = idx + text.length
      }
      assert(equal(await files(id), expected), "Disk matches backup list")
      return modal
    }
    async function confirm(ok) {
      const c = dialogs.at(-1)?.el.props
      assert(
        c?.strTitle.startsWith("Delete original launch options backup"),
        "Confirm deletion",
      )
      await act(ok ? c.onOK : c.onCancel)
    }
    const changeOriginal = async (value) => {
      await open(portal, "local")
      await type(
        value,
        props("TextField").find((p) => p.value === marker),
      )
      await wait(
        () => props("TextField").some((p) => p.value === value),
        "Edit original",
      )
      assert((await profile()).originalLaunchOptions === value, "Saved edit")
    }
    const capture = async (id, value) => {
      await open(id)
      await click("Apply")
      await wait(
        () => button("Revert") && fields[id] === COMMAND,
        "managed after capture",
      )
      assert((await files(id))[0] === value, "Backup capture")
    }
    await changeOriginal(edited)
    await open(portal)
    await click("Revert")
    await wait(
      () => fields[portal] === edited && button("Apply"),
      "Restore edited Steam command",
    )
    await capture(portal, edited)
    await open(hollow)
    assert(box.textContent.includes("(empty)"), "Empty Current")
    await click("Apply")
    await wait(() => button("Reset"), "Reset visible")
    await click("Reset")
    await wait(() => fields[hollow] === "" && button("Apply"), "Reset to empty")
    const other = "DLO_QA=other %command%"
    fields[hollow] = other
    await capture(hollow, other)
    await check("Edit, Revert, new capture, Reset and independent second game")
    const restart = async () => {
      flush(() => root.render(null))
      m.settingsService.dispose()
      m = await make()
      await rpc("prepare")
    }
    await restart()

    if (await rpc("probeFailures")) {
      await open(portal)
      const previous = await files()
      await rpc("denyHistory")
      await choose("Show")
      const modal = dialogs.at(-1)
      mount(modal.el.props.children)
      const reload = () =>
        props("DialogButton").find((p) => p.children === "Reload")
      await wait(
        () => box.textContent.includes("Failed to load backups") && reload(),
        "Unreadable history offers Reload",
      )
      assert(!box.textContent.includes(empty), "No false empty state")
      await rpc("writable", "backups", true)
      await act(() => reload().onClick())
      await wait(() => rows().length === previous.length, "Reload history")
      assert(!box.textContent.includes("Failed"), "Read error cleared")
      modal.Close()
      await open(portal)
      await rpc("denyHistory")
      const start = notes.length
      await choose("Delete all")
      await confirm(true)
      await wait(() => notes.length > start, "Delete all response")
      await rpc("writable", "backups", true)
      assert(
        equal(notes.slice(start), ["Failed to delete backups"]) &&
          equal(await files(), previous),
        "Refused delete preserves history without a success notice",
      )
      await click("Revert")
      await wait(
        () => fields[portal] === edited && button("Apply"),
        "Revert before write failure",
      )
      const blocked = "DLO_QA=blocked %command%"
      fields[portal] = blocked
      await open(portal)
      const before = await rpc("get_settings")
      await rpc("writable", "backups", false)
      const n = notes.length
      await click("Apply")
      await wait(() => notes.length > n, "Apply response")
      await rpc("writable", "backups", true)
      assert(
        equal(notes.slice(n), ["Failed to apply DLO command"]) &&
          fields[portal] === blocked &&
          equal(before, await rpc("get_settings")) &&
          equal(previous, await files()),
        "Failed Apply leaves command, settings and history intact",
      )
      await capture(portal, blocked)
      assert(
        (await profile()).originalLaunchOptions === blocked &&
          equal(await files(), [blocked, ...previous]),
        "Successful retry saves both Original and history",
      )
      await check("I/O failures are reported accurately")
      return
    }
    const list = await show([edited, marker])
    await choose("Copy to clipboard", 0, true)
    assert(
      clipboard === edited && dialogs.includes(list),
      "Exact copy without closing",
    )
    await rpc("writable", "settings", false)
    await choose("Restore", 1, true)
    await wait(
      () => notes.includes("Restore failed"),
      "restore refusal message",
    )
    assert(
      dialogs.includes(list) &&
        (await profile()).originalLaunchOptions === edited,
      "Failed restore retains list and command",
    )
    await rpc("writable", "settings", true)
    await wait(() => rows().length === 2, "Restore retry available")
    await choose("Restore", 1, true)
    await wait(
      () => !dialogs.includes(list) && notes.includes("Backup restored"),
      "Restore and close",
    )
    await restart()
    await open(portal)
    assert(
      (await profile()).originalLaunchOptions === marker &&
        box.textContent.includes(marker) &&
        fields[portal] === COMMAND,
      "Restored Original survives restart",
    )
    await check(
      "Cold reload, newest-first list, copy, failed restore, retry and persistence",
    )

    const menuList = await show([edited, marker])
    const remove = async (ok) => {
      await choose("Delete", 0, true)
      await confirm(ok)
    }
    await remove(false)
    assert(equal(await files(), [edited, marker]), "Cancel Delete")
    await rpc("writable", "backups", false)
    await remove(true)
    await wait(() => notes.includes("Delete failed"), "Delete refusal message")
    assert(
      equal(await files(), [edited, marker]),
      "Failed Delete preserved rows",
    )
    await rpc("writable", "backups", true)
    await wait(() => rows().length === 2, "Delete retry")
    await remove(true)
    await wait(() => rows().length === 1, "One row remaining")
    assert(equal(await files(), [marker]), "Deleted only selected backup")
    menuList.Close()
    await check("Single deletion cancellation, disk refusal and retry")

    // Applying the same command twice creates identical labels. Compare the
    // timestamped file IDs so deleting the wrong copy cannot pass this check.
    const backupIds = async () =>
      (await rpc("get_original_launch_options_backups", portal)).map(
        (row) => row.id,
      )
    const [older] = await backupIds()
    await open(portal)
    await click("Revert")
    await wait(
      () => fields[portal] === marker && button("Apply"),
      "Revert before repeat capture",
    )
    await capture(portal, marker)
    const duplicates = await show([marker, marker])
    const [newer, second] = await backupIds()
    assert(
      newer && older && newer !== older && second === older,
      "Distinct history entries",
    )
    await choose("Delete", 1, true)
    await confirm(true)
    await wait(() => rows().length === 1, "Delete older duplicate")
    duplicates.Close()
    await restart()
    ;(await show([marker])).Close()
    assert(equal(await backupIds(), [newer]), "Newer duplicate survived reload")
    assert(equal(await files(hollow), [other]), "Other history unchanged")
    await check(
      "Identical backup commands retain the correct file after deleting the older row",
    )

    await open(portal)
    const clear = async (ok) => {
      await choose("Delete all")
      await confirm(ok)
    }
    await clear(false)
    assert(equal(await files(), [marker]), "Cancel bulk delete")
    await rpc("writable", "backups", false)
    await clear(true)
    await wait(
      () => notes.includes("Failed to delete backups"),
      "Delete all refusal message",
    )
    assert(equal(await files(), [marker]), "Clear failure preserved history")
    await rpc("writable", "backups", true)
    await clear(true)
    await wait(
      () => notes.includes("Deleted original launch options backups"),
      "Delete all retry",
    )
    await restart()
    ;(await show([])).Close()
    ;(await show([other], hollow)).Close()
    const { profiles } = await rpc("get_settings")
    assert(
      profiles[hollow].originalLaunchOptions === other &&
        profiles[portal].originalLaunchOptions === marker,
      "Deletion preserved both originals",
    )
    await check(
      "Delete all cancellation, disk refusal, retry, empty state and other game after restart",
    )
    await open(portal)
    await act(() =>
      m.preferencesStore.setState((s) => {
        s.autoManageByScope.steam = true
      }),
    )
    assert(button("Revert").disabled, "Auto-managed Revert is locked")
    const optOut = () => toggle("Disable")
    await act(() => optOut().onChange(true))
    await restart()
    await open(portal)
    assert(
      optOut().checked && !button("Revert").disabled,
      "Opt out survived restart",
    )
    await open(hollow)
    assert(
      !optOut().checked && button("Revert").disabled,
      "Opt out is per game",
    )
    await open(portal)
    await act(() => optOut().onChange(false))
    await wait(() => button("Revert").disabled, "Re-enable automation")
    await check("Opt out and re-enable on one game only")
    await enable(true)
    await wait(() => overrideInput(), "Override input")
    const manual = '/usr/bin/printf "QA replacement"'
    await type(manual)
    assert(
      (await profile()).overrideCommand === manual,
      "Saved manual override on disk",
    )
    await restart()
    await open(portal)
    const input = () => overrideInput()?.value
    await wait(() => input() === manual, "Manual override persisted")
    assert((await rpc("launch")) === "QA replacement", "Override launched")
    picks.push(null, "/fixture/Game's Folder/Program")
    await browse()
    assert(input() === manual && picks.length === 1, "Browse cancel")
    await browse()
    await wait(
      () => input() === `'/fixture/Game'"'"'s Folder/Program'`,
      "Escaped picker path",
    )
    const picked = input()
    await enable(false)
    await restart()
    await open(portal)
    assert(
      !toggle("Enable %command%").checked && !overrideInput(),
      "Override disabled",
    )
    await enable(true)
    await wait(() => input() === picked, "Re-enable preserves path")
    await type("")
    await enable(false)
    const end = await profile()
    assert(
      !end.overrideCommandEnabled && !end.overrideCommand,
      "Override cleared",
    )
    await check(
      "Manual override, inert launch, picker cancel and selection, disable, reopen and clear",
    )
  } finally {
    root.unmount()
    m.settingsService.dispose()
  }
}
