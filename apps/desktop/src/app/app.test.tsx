import { desktopSystem } from "./theme"
import { ChakraProvider } from "@chakra-ui/react"
import { emit, TauriEvent } from "@tauri-apps/api/event"
import {
  clearMocks,
  mockConvertFileSrc,
  mockIPC,
  mockWindows,
} from "@tauri-apps/api/mocks"
import { launchOptionFactory } from "launch-options-core/shared"
import { recipeStoresStorageKey } from "launch-options-core/recipe-store/store"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { StrictMode } from "react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import App from "./app"
import { openCatalog, optionCounts } from "./desktop-core"
import { useReview } from "./store/review"
import type { LibrarySnapshot } from "./steam"

const game = {
  appId: 100,
  name: "Skylight",
  installDir: "Skylight",
  libraryPath: "/games",
  sizeOnDisk: 1024 ** 3,
  lastPlayed: 12345,
  isRedist: false,
  launchOptions: "-snapshot",
}

const library: LibrarySnapshot = {
  steamPath: "/steam",
  activeUser: 1234,
  ipcConnected: false,
  canWrite: true,
  ipcStatus: "The store client is closed.",
  games: [
    game,
    {
      ...game,
      appId: 201,
      name: "Lighthouse",
      lastPlayed: 0,
      launchOptions: "",
    },
    { ...game, appId: 302, name: "Runtime", isRedist: true },
  ],
}

const installed = {
  startMinimized: true,
  closeToTray: true,
  startAtLogin: true,
  trayAvailable: true,
  loginAvailable: true,
  trayError: null,
  loginError: null,
}

function start(snapshot: LibrarySnapshot | null = library, native = false) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  if (native) {
    vi.stubGlobal("isTauri", true)
    mockWindows("main")
  }
  mockConvertFileSrc("linux")
  let preferences = { ...installed }
  const commands = {
    run_app: vi.fn().mockResolvedValue(undefined),
    open_app_folder: vi.fn().mockResolvedValue(undefined),
    "plugin:window|destroy": vi.fn(),
    finish_window_close: vi.fn(),
    cancel_window_close: vi.fn(),
    check_for_update: vi.fn(),
    install_update: vi.fn(),
    get_desktop_preferences: vi
      .fn()
      .mockImplementation(async () => preferences),
    set_desktop_preference: vi
      .fn()
      .mockImplementation(async ({ key, value }) => {
        preferences = { ...preferences, [key]: value }
        return preferences
      }),
    get_library: snapshot
      ? vi.fn().mockResolvedValue(snapshot)
      : vi.fn().mockRejectedValue("Unavailable"),
    read_runner: vi.fn(),
    preview_command: vi.fn().mockResolvedValue("-current"),
    read_store_json: vi.fn(),
    pick_file: vi.fn(),
    pick_log_file: vi.fn(),
    read_log_file: vi.fn(),
    get_debug_log: vi.fn(),
    runner_history: vi.fn().mockResolvedValue([]),
    save_runner_settings: vi.fn(),
    save_runner_catalog: vi.fn(),
    get_live_launch_options: vi.fn().mockResolvedValue("-current"),
    save_launch_options: vi.fn(
      async ({
        appId,
        launchOptions,
      }: {
        appId: number
        launchOptions: string
      }) => ({ appId, savedValue: launchOptions }),
    ),
  }
  mockIPC(
    (command, args) =>
      commands[command as keyof typeof commands](
        args as { appId: number; launchOptions: string },
      ),
    {
      shouldMockEvents: true,
    },
  )
  render(
    <ChakraProvider value={desktopSystem}>
      {native ? (
        <StrictMode>
          <App />
        </StrictMode>
      ) : (
        <App />
      )}
    </ChakraProvider>,
  )
  return commands
}

// The listbox scrolls its highlighted option into view in the webview.
beforeEach(() => {
  HTMLElement.prototype.scrollTo = vi.fn()
  // Chakra uses CSS.escape to locate a select inside a focus trap.
  vi.stubGlobal("CSS", { escape: (value: string) => value })
})

afterEach(() => {
  vi.useRealTimers()
  Reflect.deleteProperty(HTMLElement.prototype, "scrollTo")
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, "clipboard")
  Reflect.deleteProperty(navigator, "permissions")
  vi.unstubAllGlobals()
  clearMocks()
})

const requestClose = () =>
  act(async () => emit(TauriEvent.WINDOW_CLOSE_REQUESTED))

const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name })

function clearSearch(input: HTMLElement) {
  const field = within(input.parentElement!)
  const clear = field.getByRole("button", { name: "Clear search" })
  expect(clear.getAttribute("aria-description")).toBe(
    input.getAttribute("aria-label"),
  )
  clear.focus()
  fireEvent.click(clear)
  expect(document.activeElement).toBe(input)
  expect((input as HTMLInputElement).value).toBe("")
  expect(field.queryByRole("button", { name: "Clear search" })).toBeNull()
}

// jsdom reports a zero-size viewport, so Floating UI may mark an open
// popup as detached even though the trigger has aria-expanded="true".
const openListbox = () => screen.findByRole("listbox", { hidden: true })

async function choose(trigger: HTMLElement, label: string) {
  fireEvent.click(trigger)
  const list = await openListbox()
  fireEvent.click(within(list).getByText(label))
  await waitFor(() =>
    expect(screen.queryByRole("listbox", { hidden: true })).toBeNull(),
  )
}

const editor = () =>
  screen.getByRole<HTMLInputElement>("textbox", {
    name: "Original launch options",
  })
const change = (value: string) =>
  fireEvent.change(editor(), { target: { value } })
const waitForOptions = (value: string) =>
  waitFor(() => expect(editor().value).toBe(value))

const inlinePreview = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Launch command preview",
  })

function openInlineCommand() {
  localStorage.setItem("dlo.desktop.currentCommandMode", "inline")
  fireEvent.click(button("Current launch command"))
}

async function openEditor() {
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Skylight",
    }),
  )
  await waitForOptions("-current")
}

test("starts in All apps and filters, sorts and refreshes without opening the editor", async () => {
  const api = start()
  await screen.findByText("Skylight")
  expect(screen.getByRole("heading", { name: "All apps" })).toBeTruthy()
  expect(screen.queryByText("Runtime")).toBeNull()
  const cards = () => screen.getAllByRole("article")
  expect(cards()[0].textContent).toContain("Skylight")
  await choose(screen.getByRole("combobox", { name: "Sort apps" }), "Name")
  expect(cards()[0].textContent).toContain("Lighthouse")
  fireEvent.click(button("List view"))
  expect(button("List view").getAttribute("aria-pressed")).toBe("true")
  const hint = screen.getByText("Ctrl").parentElement!
  expect(
    Array.from(hint.children, (node) => [node.tagName, node.textContent]),
  ).toEqual([
    ["KBD", "Ctrl"],
    ["SPAN", "+"],
    ["KBD", "F"],
  ])
  expect(getComputedStyle(hint).gap).toBe("var(--chakra-spacing-1)")
  fireEvent.keyDown(window, { key: "f", ctrlKey: true })
  const search = screen.getByRole("searchbox")
  expect(document.activeElement).toBe(search)
  fireEvent.change(search, { target: { value: "  SKY " } })
  expect(screen.queryByText("Ctrl")).toBeNull()
  expect(cards()).toHaveLength(1)
  expect(cards()[0].textContent).toContain("Skylight")
  fireEvent.change(search, { target: { value: "201" } })
  expect(cards()[0].textContent).toContain("Lighthouse")
  fireEvent.change(search, { target: { value: "missing" } })
  expect(
    getComputedStyle(screen.getByText("No apps match this search.")).textAlign,
  ).toBe("center")
  clearSearch(search)
  expect(cards()).toHaveLength(2)
  expect(screen.getByText("Ctrl")).toBeTruthy()
  fireEvent.click(button("All apps"))
  fireEvent.click(button("Refresh library"))
  await waitFor(() => expect(button("Refresh library").disabled).toBe(false))
  expect(api.get_library).toHaveBeenCalledTimes(2)
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
})

test("centers a decorative Steam logo over the loaded hero in both library views", async () => {
  const api = start({ ...library, games: [game] })
  const card = await screen.findByRole("article")
  const hero = card.querySelector("img")!
  const artwork = hero.parentElement!
  expect(hero.src).toBe("artwork://localhost/100")
  expect(getComputedStyle(hero).opacity).toBe("0")
  expect(artwork.querySelectorAll("img")).toHaveLength(1)
  fireEvent.load(hero)
  expect(getComputedStyle(hero).opacity).toBe("1")
  expect(getComputedStyle(hero).objectFit).toBe("cover")
  const logo = artwork.querySelectorAll("img")[1]
  expect(logo.src).toBe("artwork://localhost/logo-100")
  expect(logo.alt).toBe("")
  expect(getComputedStyle(logo).opacity).toBe("0")
  fireEvent.load(logo)
  for (const view of ["Grid view", "List view"]) {
    fireEvent.click(button(view))
    expect(artwork.contains(logo)).toBe(true)
    expect(getComputedStyle(artwork).position).toBe("relative")
    const style = getComputedStyle(logo)
    expect(style.position).toBe("absolute")
    expect(style.inset).toBe("0")
    expect(style.margin).toBe("auto")
    expect(style.height).toBe("60%")
    expect(style.width).toBe(view === "Grid view" ? "60%" : "75%")
    if (view === "Grid view") expect(style.maxWidth).toBe("calc(100% - 112px)")
    expect(style.objectFit).toBe("contain")
    expect(style.pointerEvents).toBe("none")
    expect(style.opacity).toBe("1")
    expect(within(card).queryByRole("img")).toBeNull()
    expect(button("Edit launch options for Skylight").textContent).toBe("1")
    expect(button("Run Skylight").disabled).toBe(false)
  }
  await openEditor()
  expect(api.run_app).not.toHaveBeenCalled()
})

test("keeps the hero on logo failure and the fallback on hero failure", async () => {
  start()
  const [first, second] = await screen.findAllByRole("article")
  const hero = first.querySelector("img")!
  fireEvent.load(hero)
  fireEvent.error(first.querySelectorAll("img")[1])
  const missing = second.querySelector("img")!
  const fallback = missing.parentElement!
  fireEvent.error(missing)
  for (const view of ["Grid view", "List view"]) {
    fireEvent.click(button(view))
    expect(Array.from(first.querySelectorAll("img"))).toEqual([hero])
    expect(getComputedStyle(hero).opacity).toBe("1")
    expect(second.querySelector("img")).toBeNull()
    expect(fallback.querySelector("svg")).toBeTruthy()
  }
})

test("offers only Last played and Name in the library grid and Steam list", async () => {
  start()
  await screen.findByText("Skylight")
  const sortBy = async (label: string) => {
    fireEvent.click(screen.getByRole("combobox", { name: "Sort apps" }))
    const menu = within(await openListbox())
    expect(
      menu
        .getAllByRole("option", { hidden: true })
        .map((item) => item.textContent),
    ).toEqual(["Last played", "Name"])
    fireEvent.click(menu.getByText(label))
    await waitFor(() =>
      expect(screen.queryByRole("listbox", { hidden: true })).toBeNull(),
    )
  }
  await sortBy("Name")
  expect(screen.getAllByRole("article")[0].textContent).toContain("Lighthouse")
  fireEvent.click(screen.getByRole("button", { name: /^Steam / }))
  fireEvent.click(button("List view"))
  expect(screen.getByRole("heading", { name: "Steam" })).toBeTruthy()
  await sortBy("Last played")
  expect(screen.getAllByRole("article")[0].textContent).toContain("Skylight")
})

test("counts inherited options on untouched cards and updates every app after a global edit and refresh", async () => {
  const key = "dlo.desktop.steam.1234"
  const mode = { name: "Mode", valueId: "mode", group: "Graphics" }
  const launchOptions = [
    launchOptionFactory({
      id: "hud",
      name: "HUD",
      on: "-hud",
      enableGlobally: true,
    }),
    launchOptionFactory({
      ...mode,
      id: "fast",
      on: "-fast",
      enableGlobally: true,
    }),
    launchOptionFactory({ ...mode, id: "none", valueName: "None" }),
  ]
  const initial = JSON.stringify({ launchOptions })
  localStorage.setItem(key, initial)
  localStorage.setItem(
    "dlo.desktop.preferences",
    JSON.stringify({ autoManageByScope: { steam: false } }),
  )
  const api = start()
  await screen.findByText("Skylight")
  const counts = () =>
    ["Skylight", "Lighthouse"].map(
      (name) => button("Edit launch options for " + name).textContent,
    )
  expect(counts()).toEqual(["3", "2"])
  fireEvent.click(button("List view"))
  expect(counts()).toEqual(["3", "2"])
  expect(localStorage.getItem(key)).toBe(initial)
  expect(api.save_launch_options).not.toHaveBeenCalled()
  await openEditor()
  openInlineCommand()
  expect(inlinePreview().value).toBe("-current")
  expect(api.preview_command).not.toHaveBeenCalled()
  await selectGroup("Graphics")
  const picker = screen.getByLabelText<HTMLButtonElement>("Mode")
  await choose(picker, "None")
  await waitFor(() => expect(picker.textContent).toBe("None"))
  fireEvent.click(button("Back to apps"))
  await screen.findByText("Lighthouse")
  expect(counts()).toEqual(["2", "1"])
  expect(api.get_live_launch_options).toHaveBeenCalledTimes(1)
  expect(JSON.parse(localStorage.getItem(key)!).profiles["201"]).toBeUndefined()
  localStorage.setItem(key, initial)
  api.get_library.mockResolvedValueOnce({ ...library })
  fireEvent.click(button("Refresh library"))
  await waitFor(() => expect(counts()).toEqual(["3", "2"]))
  expect(localStorage.getItem(key)).toBe(initial)
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("respects app overrides and reconciles external Steam commands without writing profiles", () => {
  const key = "dlo.desktop.steam.1234"
  const saved = JSON.stringify({
    launchOptions: [
      { id: "hud", on: "-hud", enableGlobally: true },
      {
        id: "low",
        on: "-low",
        valueId: "mode",
        group: "A",
        enableGlobally: true,
      },
      { id: "high", on: "-high", valueId: "mode", group: "B" },
      { id: "skip", on: "-skip", group: "Startup" },
      { id: "off", off: "-off" },
      { id: "fallback", valueId: "fps", fallbackValue: true, on: "-fps" },
    ],
    profiles: {
      100: {
        state: { hud: false, low: false, skip: true },
        originalLaunchOptions: "-original",
      },
      201: { state: { hud: false, high: true }, originalLaunchOptions: "" },
      302: { state: { hud: false, low: false }, originalLaunchOptions: "-old" },
    },
  })
  localStorage.setItem(key, saved)
  localStorage.setItem(key + ".applied.100", "-snapshot")
  localStorage.setItem(key + ".applied.302", "-old")
  const apps = [
    game,
    { ...library.games[1], launchOptions: "-high -off -fps" },
    library.games[2],
  ]
  expect([...optionCounts(1234, apps)]).toEqual([
    [100, 4],
    [201, 3],
    [302, 5],
  ])
  expect(localStorage.getItem(key)).toBe(saved)
})

test("applies all themes immediately and restores Jade by its stable ID without Steam writes", async () => {
  const api = start()
  await screen.findByText("Skylight")
  const root = document.documentElement
  expect(root.dataset.desktopTheme).toBe("Black & White")
  fireEvent.click(button("Settings"))
  const select = await screen.findByRole<HTMLButtonElement>("combobox", {
    name: "Theme",
  })
  const names = [
    "Black & White",
    "Amber & Walnut",
    "Mint & Forest",
    "Orchid & Aubergine",
    "Coral & Charcoal",
    "Black & Orange",
    "Jade",
  ]
  expect(getComputedStyle(select).fontFamily).toContain("Inter Variable")
  expect(desktopSystem.getRecipe("button").base.fontFamily).toContain(
    "Inter Variable",
  )
  expect(select.textContent).toBe(names[0])
  fireEvent.click(select)
  const list = await openListbox()
  expect(
    within(list)
      .getAllByRole("option", { hidden: true })
      .map((o) => o.textContent),
  ).toEqual(names)
  fireEvent.click(within(list).getByText(names[0]))
  await waitFor(() =>
    expect(select.getAttribute("aria-expanded")).toBe("false"),
  )
  for (const label of names.slice(1)) {
    await choose(select, label)
    const value = label === "Jade" ? "jade" : label
    expect(select.textContent).toBe(label)
    expect(root.dataset.desktopTheme).toBe(value)
    expect(localStorage.getItem("dlo.desktop.theme")).toBe(value)
  }
  expect(api.save_launch_options).not.toHaveBeenCalled()
  expect(api.get_library).toHaveBeenCalledTimes(1)
  cleanup()
  start()
  await screen.findByText("Skylight")
  expect(root.dataset.desktopTheme).toBe("jade")
  fireEvent.click(button("Settings"))
  expect(
    (await screen.findByRole("combobox", { name: "Theme" })).textContent,
  ).toBe("Jade")
})

test("keeps previously saved desktop theme names valid", async () => {
  localStorage.setItem("dlo.desktop.theme", "Black & Orange")
  start()
  await screen.findByText("Skylight")
  expect(document.documentElement.dataset.desktopTheme).toBe("Black & Orange")
  fireEvent.click(button("Settings"))
  expect(
    (await screen.findByRole("combobox", { name: "Theme" })).textContent,
  ).toBe("Black & Orange")
})

test("falls back to neutral for an unknown theme and reports a failed save without undoing the live choice", async () => {
  localStorage.setItem("dlo.desktop.theme", "unknown")
  start()
  await screen.findByText("Skylight")
  fireEvent.click(button("Settings"))
  const select = await screen.findByRole("combobox", { name: "Theme" })
  expect(select.textContent).toBe("Black & White")
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new Error("storage full")
  })
  await choose(select, "Mint & Forest")
  expect(document.documentElement.dataset.desktopTheme).toBe("Mint & Forest")
  expect(screen.getByRole("alert").textContent).toContain(
    "Unable to save preferences",
  )
})

test("keeps both library toolbars sticky above document-scrolled grid and list cards", async () => {
  start()
  await screen.findByText("Skylight")
  for (const store of ["All apps", "Steam"]) {
    fireEvent.click(
      screen.getByRole("button", { name: new RegExp("^" + store) }),
    )
    for (const layout of ["Grid view", "List view"]) {
      fireEvent.click(button(layout))
      const results = screen.getAllByRole("article")[0].parentElement!
      const header = button("Refresh library").closest("header")!
      expect(getComputedStyle(header).position).toBe("sticky")
      expect(header.contains(screen.getByRole("searchbox"))).toBe(true)
      expect(header.contains(button(layout))).toBe(true)
      expect(
        header.contains(screen.getByRole("heading", { name: store })),
      ).toBe(true)
      expect(getComputedStyle(results).overflowY).not.toBe("auto")
      expect(getComputedStyle(screen.getByRole("main")).overflow).toBe("clip")
      expect(getComputedStyle(screen.getByRole("complementary")).position).toBe(
        "sticky",
      )
    }
  }
})

test("keeps the artwork fixed and tints the inset header only while scrolled", async () => {
  start()
  await screen.findByText("Skylight")
  const main = screen.getByRole("main")
  const backdrop = main.firstElementChild!
  expect(getComputedStyle(backdrop).position).toBe("fixed")

  function checkHeader() {
    const header = main.querySelector("header")!
    const layer = () => getComputedStyle(header.lastElementChild!)
    expect(getComputedStyle(header).padding).toBe("var(--chakra-spacing-2)")
    expect(layer().opacity).toBe("0")
    expect(layer().transition).toBe("opacity 300ms ease")
    document.documentElement.scrollTop = 100
    fireEvent.scroll(window)
    expect(layer().opacity).toBe("1")
    document.documentElement.scrollTop = 0
    fireEvent.scroll(window)
    expect(layer().opacity).toBe("0")
  }
  checkHeader()
  await openEditor()
  expect(main.firstElementChild).toBe(backdrop)
  checkHeader()
})

test("shows the store on unplayed apps and in details without changing headings or user content", async () => {
  const name = "Steam-powered train"
  const command = "SteamDeck=1 %command% -steam"
  const api = start({ ...library, games: [{ ...game, name, lastPlayed: 0 }] })
  api.get_live_launch_options.mockResolvedValue(command)
  await screen.findByText(name)
  const filter = button("Steam 1")
  const main = within(screen.getByRole("main"))
  const heading = () => main.getByRole("heading", { level: 1 }).textContent
  for (const view of ["Grid view", "List view"]) {
    fireEvent.click(button(view))
    expect(heading()).toBe("All apps")
    const metadata = main.getByText("Steam · Never played")
    expect(metadata.previousElementSibling?.getAttribute("width")).toBe("14")
    expect(main.getByText(name)).toBeTruthy()
    fireEvent.click(filter)
    expect(filter.getAttribute("aria-current")).toBe("page")
    expect(heading()).toBe("Steam")
    expect(main.getByText("Steam · Never played")).toBeTruthy()
    fireEvent.click(button("All apps"))
    expect(heading()).toBe("All apps")
  }
  fireEvent.click(filter)
  fireEvent.click(button(`Edit launch options for ${name}`))
  await waitForOptions(command)
  const details = within(main.getByText("App ID 100").parentElement!)
  const store = details.getByText("Steam")
  expect(store.previousElementSibling?.getAttribute("width")).toBe("16")
  expect(main.getByRole("heading", { name })).toBeTruthy()
  fireEvent.click(button("Advanced"))
  expect(
    await main.findByText('Disable "Auto-manage launch options" for this app'),
  ).toBeTruthy()
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("shows a compact app hint on keyboard focus and dismisses it without navigating", async () => {
  start()
  const card = await screen.findByRole("button", {
    name: "Edit launch options for Skylight",
  })
  expect(card.hasAttribute("title")).toBe(false)
  fireEvent.keyDown(document, { key: "Tab" })
  act(() => card.focus())
  const tip = await screen.findByRole("tooltip")
  expect(tip.textContent).toBe("Skylight · App ID 100")
  expect(card.getAttribute("aria-describedby")).toBe(tip.id)
  expect(getComputedStyle(tip).lineHeight).toBe("18px")
  fireEvent.keyDown(card, { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull())
  expect(document.activeElement).toBe(card)
})

test("refreshing the library switches management preferences while preserving UI preferences", async () => {
  const api = start()
  await screen.findByText("Skylight")
  const management = "Auto-manage launch options"
  async function check(enabled: boolean, commands: boolean) {
    fireEvent.click(button("Settings"))
    const dialog = within(await screen.findByRole("dialog"))
    expect(dialog.getByLabelText<HTMLInputElement>(management).checked).toBe(
      enabled,
    )
    expect(
      dialog.getByLabelText<HTMLInputElement>("Show commands").checked,
    ).toBe(commands)
    return dialog
  }
  async function switchTo(activeUser: number) {
    fireEvent.click(button("Close settings"))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    api.get_library.mockResolvedValueOnce({ ...library, activeUser })
    fireEvent.click(button("Refresh library"))
    await screen.findByText("Skylight")
  }
  const dialog = await check(true, false)
  fireEvent.click(dialog.getByText(management))
  fireEvent.click(dialog.getByText("Show commands"))
  await switchTo(4321)
  await check(true, true)
  await switchTo(library.activeUser)
  await check(false, true)
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("applies Settings immediately and keeps them after closing with Escape or the close icon", async () => {
  start()
  await screen.findByText("Skylight")
  fireEvent.click(screen.getByText("Settings"))
  const settings = within(await screen.findByRole("dialog"))
  const homeTab = settings.getByRole("combobox", { name: "Home tab" })
  const sort = settings.getByRole("combobox", { name: "Sort launch options" })
  const redists = settings.getByLabelText("Show redistributables")
  const theme = settings.getByRole("combobox", { name: "Theme" })
  const minimized = await settings.findByLabelText("Start minimized")
  expect(settings.queryByText("Show tray icon")).toBeNull()
  expect(minimized.hasAttribute("aria-describedby")).toBe(false)
  const close = settings.getByLabelText("Close to tray")
  const login = settings.getByLabelText("Start at login")
  const developer = settings.getByRole("button", { name: "Developer options" })
  expect(settings.queryByText("Copy DLO command")).toBeNull()
  const controls = Array.from(
    screen
      .getByRole("dialog")
      .querySelectorAll('button, input[type="checkbox"]'),
  )
  expect(controls.slice(0, 2)).toEqual([homeTab, sort])
  expect(controls.indexOf(sort)).toBeLessThan(controls.indexOf(redists))
  expect(
    controls.slice(controls.indexOf(redists), controls.indexOf(developer) + 1),
  ).toEqual([redists, theme, minimized, close, login, developer])
  expect(settings.getAllByText(/steam/i)).toHaveLength(1)
  expect(
    settings.getByLabelText<HTMLInputElement>(
      "Auto-manage Non-Steam App Launch Options",
    ).checked,
  ).toBe(false)
  expect(settings.getByLabelText("Auto-manage launch options")).toBeTruthy()
  expect(settings.queryByText(library.ipcStatus)).toBeNull()
  expect(settings.queryByText(library.steamPath)).toBeNull()
  expect(settings.queryByRole("button", { name: "Done" })).toBeNull()
  fireEvent.click(settings.getByText("Show redistributables"))
  await screen.findByText("Runtime")
  fireEvent.keyDown(button("Close settings"), { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  fireEvent.click(button("Settings"))
  expect(
    (await screen.findByLabelText<HTMLInputElement>("Show redistributables"))
      .checked,
  ).toBe(true)
  fireEvent.click(button("Close settings"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(screen.getByText("Runtime")).toBeTruthy()
})

test("startup and close preferences save independently without a library or changing the current window", async () => {
  const api = start(null, true)
  await screen.findByText("Try again")
  expect(api.get_desktop_preferences).not.toHaveBeenCalled()
  fireEvent.click(button("Settings"))
  const minimized =
    await screen.findByLabelText<HTMLInputElement>("Start minimized")
  const close = screen.getByLabelText<HTMLInputElement>("Close to tray")
  const login = screen.getByLabelText<HTMLInputElement>("Start at login")
  expect(screen.queryByText(/simulated in this preview/)).toBeNull()
  expect(screen.queryByText("Check for updates automatically")).toBeNull()
  expect([minimized.checked, close.checked, login.checked]).toEqual([
    true,
    true,
    true,
  ])
  expect(api.set_desktop_preference).not.toHaveBeenCalled()
  fireEvent.click(minimized)
  await waitFor(() => expect(minimized.checked).toBe(false))
  expect(close.disabled).toBe(false)
  expect(close.checked).toBe(true)
  expect(login.checked).toBe(true)
  expect(minimized.hasAttribute("aria-describedby")).toBe(false)
  fireEvent.click(close)
  await waitFor(() => expect(close.checked).toBe(false))
  fireEvent.click(login)
  await waitFor(() => expect(login.checked).toBe(false))
  expect(api.set_desktop_preference.mock.calls.map(([args]) => args)).toEqual([
    { key: "startMinimized", value: false },
    { key: "closeToTray", value: false },
    { key: "startAtLogin", value: false },
  ])
  fireEvent.click(button("Close settings"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  fireEvent.click(button("Settings"))
  expect(
    (await screen.findByLabelText<HTMLInputElement>("Start minimized")).checked,
  ).toBe(false)
  expect(screen.getByLabelText<HTMLInputElement>("Close to tray").checked).toBe(
    false,
  )
  expect(
    (await screen.findByLabelText<HTMLInputElement>("Start at login")).checked,
  ).toBe(false)
  expect(api.finish_window_close).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  expect(api.save_runner_settings).not.toHaveBeenCalled()
})

test("tray outages warn under Start minimized and disable Close to tray until recovery", async () => {
  const api = start(library, true)
  await screen.findByText("Skylight")
  let resolve!: (value: typeof installed) => void
  api.get_desktop_preferences.mockImplementationOnce(
    () => new Promise((r) => (resolve = r)),
  )
  fireEvent.click(button("Settings"))
  await screen.findByText("Loading...")
  const unavailable = {
    ...installed,
    trayAvailable: false,
    loginAvailable: false,
    startAtLogin: false,
    trayError:
      "The system tray is unavailable. Closing the window will quit Launch Options.",
    loginError: "Start at login is available in the installed app.",
  }
  const changed = (snapshot: object) =>
    act(async () => emit("desktop-preferences-changed", snapshot))
  await changed(unavailable)
  await act(async () => resolve(installed))
  const minimized =
    await screen.findByLabelText<HTMLInputElement>("Start minimized")
  const close = screen.getByLabelText<HTMLInputElement>("Close to tray")
  const login = screen.getByLabelText<HTMLInputElement>("Start at login")
  expect([minimized.disabled, close.disabled, login.disabled]).toEqual([
    false,
    true,
    true,
  ])
  expect(close.checked).toBe(true)
  expect(minimized.getAttribute("aria-describedby")).toBe(
    screen.getByText(unavailable.trayError).id,
  )
  expect(login.getAttribute("aria-describedby")).toBe(
    screen.getByText(unavailable.loginError).id,
  )
  fireEvent.click(screen.getByText("Close to tray"))
  fireEvent.click(screen.getByText("Start at login"))
  expect(api.set_desktop_preference).not.toHaveBeenCalled()
  api.set_desktop_preference.mockResolvedValueOnce({
    ...unavailable,
    startMinimized: false,
  })
  fireEvent.click(minimized)
  await waitFor(() => expect(minimized.checked).toBe(false))
  expect(close.disabled).toBe(true)
  expect(close.checked).toBe(true)
  await changed({ ...installed, startMinimized: false })
  expect([minimized.disabled, close.disabled, login.disabled]).toEqual([
    false,
    false,
    false,
  ])
  expect(screen.queryByText(unavailable.trayError)).toBeNull()
  expect(minimized.hasAttribute("aria-describedby")).toBe(false)
  expect(close.checked).toBe(true)
  expect(minimized.checked).toBe(false)
})

test("desktop switches retry a failed read and recover a rejected save in place", async () => {
  const api = start()
  await screen.findByText("Skylight")
  api.get_desktop_preferences.mockRejectedValueOnce(
    "Unable to load preferences.",
  )
  fireEvent.click(button("Settings"))
  await screen.findByText("Unable to load preferences.")
  expectBannerAction("Reload")
  fireEvent.click(button("Reload"))
  const login = await screen.findByLabelText<HTMLInputElement>("Start at login")
  expect(document.activeElement).toBe(screen.getByLabelText("Start minimized"))
  expect(
    screen.getByText("Tray and login settings are simulated in this preview."),
  ).toBeTruthy()
  api.set_desktop_preference.mockRejectedValueOnce(
    "Could not update the startup entry.",
  )
  login.focus()
  fireEvent.click(login)
  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toBe("Could not update the startup entry.")
  expect(login.getAttribute("aria-describedby")).toBe(alert.id)
  expect(document.activeElement).toBe(login)
  expect(login.checked).toBe(true)
  expect(api.get_desktop_preferences).toHaveBeenCalledTimes(3)
  fireEvent.click(login)
  await waitFor(() => expect(login.checked).toBe(false))
  expect(screen.queryByRole("alert")).toBeNull()
})

test("a rejected Start minimized save retains the confirmed state and focus until retry", async () => {
  const api = start(library, true)
  await screen.findByText("Skylight")
  fireEvent.click(button("Settings"))
  const minimized =
    await screen.findByLabelText<HTMLInputElement>("Start minimized")
  api.set_desktop_preference.mockRejectedValueOnce(
    "Unable to save preferences.",
  )
  minimized.focus()
  fireEvent.click(minimized)
  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toBe("Unable to save preferences.")
  expect(minimized.getAttribute("aria-describedby")).toBe(alert.id)
  expect(document.activeElement).toBe(minimized)
  expect(minimized.checked).toBe(true)
  fireEvent.click(minimized)
  await waitFor(() => expect(minimized.checked).toBe(false))
  expect(screen.queryByRole("alert")).toBeNull()
  expect(minimized.hasAttribute("aria-describedby")).toBe(false)
})

test("Windows startup approval disabled during save shows one alert and reloads the disabled switch", async () => {
  const api = start(library, true)
  await screen.findByText("Skylight")
  const loginError =
    "To start at login, turn on Launch Options in Windows Startup Apps."
  api.get_desktop_preferences
    .mockResolvedValueOnce({ ...installed, generation: 1 })
    .mockResolvedValue({
      ...installed,
      generation: 2,
      startAtLogin: false,
      loginAvailable: false,
      loginError,
    })
  api.set_desktop_preference.mockRejectedValueOnce(loginError)
  fireEvent.click(button("Settings"))
  const login = await screen.findByLabelText<HTMLInputElement>("Start at login")
  fireEvent.click(login)
  await waitFor(() => expect(login.disabled).toBe(true))
  expect(login.checked).toBe(false)
  expect(screen.getByText(loginError).getAttribute("role")).toBe("alert")
})

test("native close drains Original edits made while a desktop preference is saving", async () => {
  const api = start(library, true)
  await openEditor()
  fireEvent.click(button("Settings"))
  let finish!: () => void
  api.set_desktop_preference.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ ...installed, closeToTray: false })
      }),
  )
  fireEvent.click(await screen.findByLabelText("Close to tray"))
  await waitFor(() => expect(api.set_desktop_preference).toHaveBeenCalledOnce())
  fireEvent.click(button("Close settings"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  await requestClose()
  expect(api.finish_window_close).not.toHaveBeenCalled()
  change("-late")
  await waitForOptions("-late")
  await act(async () => finish())
  await waitFor(() => expect(api.finish_window_close).toHaveBeenCalledOnce())
  expect(api.save_launch_options).toHaveBeenCalledWith(
    expect.objectContaining({ launchOptions: "-late" }),
  )
  expect(api.save_launch_options.mock.invocationCallOrder[0]).toBeLessThan(
    api.finish_window_close.mock.invocationCallOrder[0],
  )
})

test("native close waits for desktop preferences even after dismissing Settings and cancels Quit on failure", async () => {
  const api = start(library, true)
  await screen.findByText("Skylight")
  fireEvent.click(button("Settings"))
  const minimized =
    await screen.findByLabelText<HTMLInputElement>("Start minimized")
  let reject!: (reason: string) => void
  api.set_desktop_preference.mockImplementationOnce(
    () => new Promise((_, r) => (reject = r)),
  )
  minimized.focus()
  fireEvent.click(minimized)
  await waitFor(() =>
    expect(minimized.getAttribute("aria-disabled")).toBe("true"),
  )
  expect(document.activeElement).toBe(minimized)
  expect(minimized.checked).toBe(true)
  fireEvent.click(minimized)
  expect(api.set_desktop_preference).toHaveBeenCalledTimes(1)
  fireEvent.click(button("Close settings"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  await requestClose()
  await requestClose()
  expect(api.finish_window_close).not.toHaveBeenCalled()
  await act(async () => reject("Unable to save preferences."))
  expect(api.cancel_window_close).toHaveBeenCalledTimes(1)
  expect(screen.getByRole("alert").textContent).toContain(
    "Unable to save preferences.",
  )
  await requestClose()
  expect(api.finish_window_close).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole("alert")).toBeNull()
  expect(api["plugin:window|destroy"]).not.toHaveBeenCalled()
})

test("a launcher warning leaves the library and Settings accessible until recovery", async () => {
  const api = start({ ...library, usesRunner: true })
  const runner = { home: "/fixture", settings: null, ready: false }
  api.read_runner.mockResolvedValue({
    ...runner,
    warning: "Could not set up the shared launchers.",
  })
  await screen.findByText("Could not set up the shared launchers.")
  expect(button("Edit launch options for Skylight").disabled).toBe(false)
  fireEvent.click(button("Settings"))
  await screen.findByLabelText("Start minimized")
  fireEvent.click(button("Close settings"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  api.read_runner.mockResolvedValue({ ...runner, ready: true })
  fireEvent.click(button("Refresh library"))
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  expect(api.save_runner_settings).not.toHaveBeenCalled()
})

test("older update replies and events cannot revert a newer automatic update preference", async () => {
  const api = start(library, true)
  await screen.findByText("Skylight")
  const initial = { ...installed, generation: 1, updates: { automatic: true } }
  const older = { ...initial, generation: 2 }
  api.get_desktop_preferences.mockResolvedValue(initial)
  api.set_desktop_preference.mockResolvedValue({
    ...installed,
    generation: 3,
    updates: { automatic: false },
  })
  let finish!: () => void
  api.check_for_update.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(older)
      }),
  )
  fireEvent.click(button("Settings"))
  const toggle = await screen.findByLabelText<HTMLInputElement>(
    "Check for updates automatically",
  )
  fireEvent.click(button("Check for updates"))
  await screen.findByText(/Checking for updates/)
  fireEvent.click(toggle)
  await waitFor(() => expect(toggle.checked).toBe(false))
  await act(async () => emit("desktop-preferences-changed", older))
  expect(toggle.checked).toBe(false)
  await act(async () => finish())
  expect(toggle.checked).toBe(false)
  expect(screen.queryByText("Launch Options is up to date.")).toBeNull()
})

test("signed desktop update checks support opt-out, manual retry and version-bound installation", async () => {
  const api = start(null, true)
  const snapshot = { ...installed, updates: { automatic: true } }
  const manual = { ...installed, updates: { automatic: false } }
  api.get_desktop_preferences.mockResolvedValue(snapshot)
  api.set_desktop_preference.mockResolvedValue(manual)
  await screen.findByText("Try again")
  fireEvent.click(button("Settings"))
  const toggle = await screen.findByLabelText<HTMLInputElement>(
    "Check for updates automatically",
  )
  fireEvent.click(toggle)
  await waitFor(() => expect(toggle.checked).toBe(false))
  expect(api.set_desktop_preference).toHaveBeenCalledWith({
    key: "automaticUpdates",
    value: false,
  })
  api.check_for_update
    .mockRejectedValueOnce("Could not check for updates.")
    .mockResolvedValueOnce(manual)
  fireEvent.click(button("Check for updates"))
  await screen.findByText("Could not check for updates.")
  fireEvent.click(button("Check for updates"))
  await screen.findByText("Launch Options is up to date.")
  await act(async () =>
    emit("desktop-preferences-changed", {
      ...manual,
      updates: { automatic: false, checking: true },
    }),
  )
  expect(button("Check for updates").disabled).toBe(true)
  await act(async () =>
    emit("desktop-preferences-changed", {
      ...manual,
      updates: { automatic: false, version: "1.2.3" },
    }),
  )
  await screen.findByText("Launch Options 1.2.3 is available.")
  expect(api.install_update).not.toHaveBeenCalled()
  let reject!: (message: string) => void
  api.install_update.mockImplementationOnce(
    () =>
      new Promise((_, r) => {
        reject = r
      }),
  )
  fireEvent.click(button("Install and restart"))
  await screen.findByText("Installing update…")
  expect(api.install_update).toHaveBeenCalledWith({ version: "1.2.3" })
  expect(button("Close settings").disabled).toBe(true)
  await requestClose()
  expect(api.finish_window_close).not.toHaveBeenCalled()
  expect(api.cancel_window_close).toHaveBeenCalledTimes(1)
  await act(async () => reject("Could not install the update."))
  await screen.findByText("Could not install the update.")
  expect(button("Close settings").disabled).toBe(false)
  fireEvent.click(button("Install and restart"))
  await waitFor(() => expect(api.install_update).toHaveBeenCalledTimes(2))
})

test("a failed pending edit prevents update installation and restart", async () => {
  const api = start(library, true)
  api.get_desktop_preferences.mockResolvedValue({
    ...installed,
    updates: { automatic: true, version: "1.2.3" },
  })
  await openEditor()
  api.save_launch_options.mockRejectedValue("Permission denied")
  change("-keep")
  await waitForOptions("-keep")
  fireEvent.click(button("Settings"))
  fireEvent.click(await screen.findByText("Install and restart"))
  await screen.findByText(/Could not finish saving/)
  expect(api.install_update).not.toHaveBeenCalled()
  expect(api.finish_window_close).not.toHaveBeenCalled()
})

test("native close honors repeated tray requests without any library", async () => {
  const api = start(null, true)
  await screen.findByText("Try again")
  await requestClose()
  await requestClose()
  expect(api.finish_window_close).toHaveBeenCalledTimes(2)
  expect(api["plugin:window|destroy"]).not.toHaveBeenCalled()
})

test("native close cancels Quit and keeps the editor on failed save", async () => {
  const api = start(library, true)
  await openEditor()
  api.save_launch_options.mockRejectedValueOnce("Permission denied")
  change("-keep")
  await waitForOptions("-keep")
  await requestClose()
  await waitFor(() => expect(api.cancel_window_close).toHaveBeenCalledTimes(1))
  expect(api.finish_window_close).not.toHaveBeenCalled()
  expect(api["plugin:window|destroy"]).not.toHaveBeenCalled()
  expect(screen.getByText(/Could not finish saving/)).toBeTruthy()
  expect(editor()).toBeTruthy()
})

function expectBannerAction(name: string) {
  const action = button(name)
  const banner = action.closest('[role="alert"]')!
  expect(banner.lastElementChild).toBe(action)
  const text = getComputedStyle(action.previousElementSibling!)
  expect(text.flexGrow).toBe("1")
  expect(text.overflowWrap).toBe("anywhere")
}

test("runs only the chosen app and reports a failed Steam handoff", async () => {
  const api = start()
  await screen.findByText("Skylight")
  api.run_app.mockRejectedValueOnce("No handler.")
  document.documentElement.scrollTop = 450
  fireEvent.click(button("Run Lighthouse"))
  expect(api.run_app).toHaveBeenCalledExactlyOnceWith({ appId: 201 })
  await screen.findByText(/Could not run Lighthouse.*No handler/)
  expect(document.documentElement.scrollTop).toBe(0)
  expectBannerAction("Dismiss error")
  fireEvent.click(button("Dismiss error"))
  expect(screen.queryByRole("alert")).toBeNull()
  expect(api.get_library).toHaveBeenCalledOnce()
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
})

function pendingScan(api: ReturnType<typeof start>) {
  let finish!: (snapshot: LibrarySnapshot) => void
  api.get_library.mockReturnValueOnce(
    new Promise<LibrarySnapshot>((resolve) => {
      finish = resolve
    }),
  )
  return finish
}

function lighthouseFirst(): LibrarySnapshot {
  return {
    ...library,
    games: [
      game,
      { ...library.games[1], lastPlayed: Math.floor(Date.now() / 1000) },
    ],
  }
}

test("Run joins a pending scan and rechecks once if Steam still reports the old time", async () => {
  const api = start()
  await screen.findByText("Lighthouse")
  const finish = pendingScan(api)
  vi.useFakeTimers()
  fireEvent.focus(window)
  await act(async () => fireEvent.click(button("Run Lighthouse")))
  expect(api.run_app).toHaveBeenCalledExactlyOnceWith({ appId: 201 })
  expect(button("Run Lighthouse").disabled).toBe(false)
  await act(async () => vi.advanceTimersByTimeAsync(3500))
  fireEvent.click(button("Refresh library"))
  expect(api.get_library).toHaveBeenCalledTimes(2)
  expect(screen.getAllByRole("article")[0].textContent).toContain("Skylight")
  expect(screen.getByText(/Never played/)).toBeTruthy()
  api.get_library.mockResolvedValueOnce(lighthouseFirst())
  await act(async () => finish(library))
  expect(screen.getAllByRole("article")[0].textContent).toContain("Lighthouse")
  expect(screen.getByText(/Just now/)).toBeTruthy()
  await act(async () => vi.advanceTimersByTimeAsync(60000))
  expect(api.get_library).toHaveBeenCalledTimes(3)
})

test("Run in details waits for Back before scanning and rechecks a delayed Last played", async () => {
  const api = start()
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Lighthouse",
    }),
  )
  await waitForOptions("-current")
  vi.useFakeTimers()
  await act(async () => fireEvent.click(button("Run")))
  expect(api.run_app).toHaveBeenCalledExactlyOnceWith({ appId: 201 })
  expect(api.get_library).toHaveBeenCalledOnce()
  expect(editor().value).toBe("-current")
  await act(async () => fireEvent.click(button("Back to apps")))
  expect(api.get_library).toHaveBeenCalledTimes(2)
  expect(screen.getByText(/Never played/)).toBeTruthy()
  api.get_library.mockResolvedValueOnce(lighthouseFirst())
  await act(async () => vi.advanceTimersByTimeAsync(3500))
  expect(screen.getAllByRole("article")[0].textContent).toContain("Lighthouse")
  expect(api.get_library).toHaveBeenCalledTimes(3)
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("a successful Run from the list refreshes immediately and never retries across accounts", async () => {
  const api = start()
  await screen.findByText("Lighthouse")
  vi.useFakeTimers()
  api.get_library.mockResolvedValueOnce(lighthouseFirst())
  await act(async () => fireEvent.click(button("Run Lighthouse")))
  expect(screen.getAllByRole("article")[0].textContent).toContain("Lighthouse")
  await act(async () => vi.advanceTimersByTimeAsync(3500))
  expect(api.get_library).toHaveBeenCalledTimes(2)
  api.get_library.mockResolvedValueOnce({ ...library, activeUser: 1235 })
  await act(async () => fireEvent.click(button("Run Skylight")))
  await act(async () => vi.advanceTimersByTimeAsync(3500))
  expect(api.get_library).toHaveBeenCalledTimes(3)
})

test("a late Run completion cannot start a scan after navigation", async () => {
  const api = start()
  await screen.findByText("Lighthouse")
  let finish!: () => void
  api.run_app.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve
    }),
  )
  fireEvent.click(button("Run Lighthouse"))
  await openEditor()
  await act(async () => finish())
  expect(editor().value).toBe("-current")
  expect(api.get_library).toHaveBeenCalledOnce()
  vi.useFakeTimers()
  await act(async () => fireEvent.click(button("Back to apps")))
  await act(async () => vi.advanceTimersByTimeAsync(3500))
  expect(api.get_library).toHaveBeenCalledTimes(2)
})

test("opens only the selected app folder from search and Advanced without running or saving", async () => {
  const api = start()
  await openEditor()
  searchOptions("Original")
  const folder = button("Open app folder")
  expect(button("Run").nextElementSibling).toBe(folder)
  expect(
    folder.compareDocumentPosition(screen.getByLabelText("Search groups")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  fireEvent.click(folder)
  expect(api.open_app_folder).toHaveBeenCalledExactlyOnceWith({ appId: 100 })
  await waitFor(() => expect(folder.disabled).toBe(false))
  expect(
    screen.getByLabelText<HTMLInputElement>("Search launch options and presets")
      .value,
  ).toBe("Original")

  fireEvent.click(button("Back to apps"))
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Lighthouse",
    }),
  )
  await waitForOptions("-current")
  await selectGroup("Advanced")
  fireEvent.click(button("Open app folder"))
  await waitFor(() =>
    expect(api.open_app_folder).toHaveBeenNthCalledWith(2, { appId: 201 }),
  )
  expect(api.run_app).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("reports a missing app folder and allows retry even in read-only mode", async () => {
  const api = start({ ...library, canWrite: false })
  api.open_app_folder.mockRejectedValueOnce("Folder missing.")
  await openEditor()
  const folder = button("Open app folder")
  document.documentElement.scrollTop = 320
  fireEvent.click(folder)
  await screen.findByText(
    /Could not open the folder for Skylight.*Folder missing/,
  )
  expect(document.documentElement.scrollTop).toBe(0)
  document.documentElement.scrollTop = 240
  fireEvent.click(folder)
  await waitFor(() => expect(folder.disabled).toBe(false))
  expect(screen.queryByText(/Folder missing/)).toBeNull()
  expect(document.documentElement.scrollTop).toBe(240)
  expect(api.open_app_folder).toHaveBeenCalledTimes(2)
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("groups both libraries above the independent definition managers", async () => {
  const api = start()
  await screen.findByText("Skylight")
  const [libraryNav, optionNav] = screen.getAllByRole("navigation")
  expect(libraryNav.getAttribute("aria-label")).toBe("Library")
  expect(optionNav.getAttribute("aria-label")).toBe("Launch options")
  expect(getComputedStyle(libraryNav.closest("aside")!).gap).toBe(
    "var(--chakra-spacing-6)",
  )
  for (const nav of [libraryNav, optionNav]) {
    expect(getComputedStyle(nav).gap).toBe("var(--chakra-spacing-2)")
    expect(getComputedStyle(nav).marginTop).toMatch(/^(0px)?$/)
  }
  const steam = button("Steam 2")
  const shortcut = button("Launch options")
  expect(within(libraryNav).getAllByRole("button")).toEqual([
    button("All apps"),
    steam,
  ])
  expect(within(optionNav).getAllByRole("button")).toEqual([
    button("Recipe store"),
    shortcut,
    button("Env. variable merges"),
  ])
  fireEvent.click(steam)
  expect(screen.getByRole("heading", { name: "Steam" })).toBeTruthy()
  fireEvent.click(shortcut)
  await screen.findByText("New launch option")
  expect(shortcut.getAttribute("aria-current")).toBe("page")
  expect(steam.hasAttribute("aria-current")).toBe(false)
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
  fireEvent.click(steam)
  await screen.findByRole("heading", { name: "Steam" })
  fireEvent.click(button("All apps"))
  await screen.findByRole("heading", { name: "All apps" })
  expect(button("All apps").getAttribute("aria-current")).toBe("page")
  expect(steam.hasAttribute("aria-current")).toBe(false)
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("the card opens its editor even when cover art is missing", async () => {
  const api = start()
  await screen.findByText("Skylight")
  const card = screen.getAllByRole("article")[0]
  fireEvent.error(card.querySelector("img")!)
  expect(card.querySelector("img")).toBeNull()
  expect(button("Edit launch options for Skylight").textContent).toBe("1")
  fireEvent.click(button("Edit launch options for Skylight"))
  await waitForOptions("-current")
  expect(api.get_live_launch_options).toHaveBeenCalledExactlyOnceWith({
    appId: 100,
    activeUser: 1234,
  })
})

const mergeNav = "Env. variable merges"
const catalogInput = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name })
function fillCatalog(name: string, value: string) {
  fireEvent.change(catalogInput(name), { target: { value } })
}

test("launch manager preserves a New draft and edits and removes individual dropdown members without a game", async () => {
  const key = "dlo.desktop.steam.1234"
  const initial = JSON.stringify({
    launchOptions: [
      launchOptionFactory({
        id: "new",
        name: "Zoom",
        valueId: "zoom",
        valueName: "Large",
        on: "-large",
      }),
      launchOptionFactory({
        id: "two",
        name: "Zoom",
        valueId: "zoom",
        valueName: "Small",
        on: "-small",
      }),
      launchOptionFactory({ id: "empty" }),
    ],
  })
  localStorage.setItem(key, initial)
  const api = start({ ...library, games: [] })
  await screen.findByRole("heading", { name: "All apps" })
  fireEvent.click(button("Launch options"))
  const nav = await screen.findByRole("navigation", {
    name: "Launch options list",
  })
  expect(
    within(nav)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["New launch option", "Zoom", "Zoom", "Unnamed"])
  fillCatalog("Name", "Test draft")
  const zoom = () => within(nav).getAllByRole("button", { name: "Zoom" })
  fireEvent.click(zoom()[0])
  await screen.findByDisplayValue("-large")
  expect(localStorage.getItem(key)).toBe(initial)
  fireEvent.click(button("Advanced"))
  await screen.findByDisplayValue("Large")
  await choose(screen.getByLabelText("Value ID Quick select"), "None")
  await waitFor(() => expect(catalogInput("Value ID").value).toBe(""))
  await choose(screen.getByLabelText("Value ID Quick select"), "zoom")
  await waitFor(() => expect(catalogInput("Value ID").value).toBe("zoom"))
  fillCatalog("Name", "Changed")
  const saved = () => JSON.parse(localStorage.getItem(key)!).launchOptions
  await waitFor(() => expect(saved()[0].name).toBe("Changed"))
  expect(saved()[1].name).toBe("Zoom")
  fireEvent.click(button("Remove launch option"))
  await screen.findByText('Do you want to remove the "Large" dropdown value?')
  fireEvent.click(await screen.findByText("Cancel"))
  expect(saved()).toHaveLength(3)
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(screen.queryByText("Launch option removed")).toBeNull()
  fireEvent.click(button("Remove launch option"))
  fireEvent.click(await screen.findByText("Confirm"))
  await expectSuccessToast("Launch option removed", "Large has been removed.")
  await waitFor(() =>
    expect(saved().map((row: { id: string }) => row.id)).toEqual([
      "two",
      "empty",
    ]),
  )
  await screen.findByDisplayValue("Test draft")
  fireEvent.click(button("Add launch option"))
  await waitFor(() => expect(saved()[0].name).toBe("Test draft"))
  await waitFor(() => expect(catalogInput("Name").value).toBe(""))
  fireEvent.click(button(mergeNav))
  await screen.findByText("New merge")
  fireEvent.click(button("Launch options"))
  await screen.findByText("Test draft")
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
}, 20000)

test("merge manager persists settings only and details use the changed delimiter", async () => {
  const launchOptions = ["one", "two"].map((v) =>
    launchOptionFactory({
      id: v,
      name: v,
      on: "TEST=" + v,
      enableGlobally: true,
    }),
  )
  let settings = JSON.stringify({
    profiles: { "100": { state: {}, originalLaunchOptions: "-base" } },
    launchOptions,
    environmentVariableMerges: [],
    extra: true,
  })
  const api = start({ ...library, usesRunner: true })
  api.read_runner.mockImplementation(async () => ({
    home: "/fixture",
    ready: true,
    settings,
  }))
  api.get_live_launch_options.mockResolvedValue("~/.dlo/run %command%")
  api.save_runner_catalog.mockImplementation(async ({ change }) => {
    expect(change).toEqual({
      activeUser: 1234,
      expectedSettings: settings,
      settings: expect.any(String),
    })
    settings = change.settings
  })
  await screen.findByText("Skylight")
  fireEvent.click(button(mergeNav))
  await screen.findByText("New merge")
  fillCatalog("Environment variable name", "TEST")
  fillCatalog("Delimiter", ":")
  expect(api.save_runner_catalog).not.toHaveBeenCalled()
  fireEvent.click(button("Add environment variable merge"))
  await expectSuccessToast(
    "Environment variable merge added",
    "TEST has been added.",
  )
  await waitFor(() => expect(catalogInput("Delimiter").value).toBe(""))
  fillCatalog("Environment variable name", "Unsubmitted")
  fireEvent.click(button("TEST"))
  await screen.findByDisplayValue(":")
  fireEvent.click(button("New merge"))
  await screen.findByDisplayValue("Unsubmitted")
  fireEvent.click(button("TEST"))
  await screen.findByDisplayValue(":")
  fillCatalog("Delimiter", ";")
  fireEvent.click(button("All apps"))
  await screen.findByText("Skylight")
  expect(JSON.parse(settings)).toMatchObject({
    extra: true,
    profiles: { "100": { originalLaunchOptions: "-base" } },
    environmentVariableMerges: [{ name: "TEST", delimiter: ";" }],
  })
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
  fireEvent.click(button("Edit launch options for Skylight"))
  await waitForOptions("-base")
  api.preview_command.mockResolvedValue("TEST=one;two %command% -base")
  openInlineCommand()
  await waitFor(() =>
    expect(inlinePreview().value).toBe("TEST=one;two %command% -base"),
  )
  expect(api.preview_command).toHaveBeenCalledExactlyOnceWith({
    appId: 100,
    settings: {
      profiles: { "100": { state: {}, originalLaunchOptions: "-base" } },
      launchOptions,
      environmentVariableMerges: [
        expect.objectContaining({ name: "TEST", delimiter: ";" }),
      ],
    },
  })
  fireEvent.click(button(mergeNav))
  fireEvent.click(await screen.findByText("TEST"))
  await screen.findByDisplayValue(";")
  fillCatalog("Environment variable name", "RENAMED")
  await screen.findByText("RENAMED")
  fireEvent.click(button("Remove environment variable merge"))
  fireEvent.click(await screen.findByText("Confirm"))
  await expectSuccessToast(
    "Environment variable merge removed",
    "RENAMED has been removed.",
  )
  await waitFor(() =>
    expect(JSON.parse(settings).environmentVariableMerges).toEqual([]),
  )
  await waitFor(() =>
    expect(button("New merge").getAttribute("aria-pressed")).toBe("true"),
  )
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
}, 20000)

test("launch manager confirms global enablement and updates all cards without writing to Steam", async () => {
  const key = "dlo.desktop.steam.1234"
  const initial = JSON.stringify({
    launchOptions: [
      launchOptionFactory({ id: "opt", name: "Logging", on: "LOG=1" }),
    ],
    profiles: {
      "100": { state: { opt: false }, originalLaunchOptions: "-snapshot" },
    },
  })
  localStorage.setItem(key, initial)
  const api = start()
  await screen.findByText("Skylight")
  fireEvent.click(button("Launch options"))
  fireEvent.click(await screen.findByText("Logging"))
  await screen.findByDisplayValue("LOG=1")
  fireEvent.click(screen.getByLabelText("Enable globally"))
  await screen.findByText("Confirm")
  expect(localStorage.getItem(key)).toBe(initial)
  fireEvent.click(button("Confirm"))
  await waitFor(() =>
    expect(
      JSON.parse(localStorage.getItem(key)!).launchOptions[0].enableGlobally,
    ).toBe(true),
  )
  expect(
    JSON.parse(localStorage.getItem(key)!).profiles["100"].state.opt,
  ).toBeUndefined()
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  fireEvent.click(button("All apps"))
  await screen.findByText("Skylight")
  expect(button("Edit launch options for Skylight").textContent).toBe("2")
  expect(button("Edit launch options for Lighthouse").textContent).toBe("1")
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
}, 15000)

test("manager navigation follows a reloaded local catalog after a stale save", async () => {
  start({ ...library, games: [] })
  await screen.findByRole("heading", { name: "All apps" })
  fireEvent.click(button(mergeNav))
  await screen.findByText("New merge")
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      environmentVariableMerges: [
        { id: "external", name: "EXTERNAL", delimiter: ":" },
      ],
    }),
  )
  fillCatalog("Environment variable name", "TEST")
  fireEvent.click(button("Add environment variable merge"))
  fireEvent.click(await screen.findByText("Reload"))
  await screen.findByRole("button", { name: "EXTERNAL" })
  fillCatalog("Environment variable name", "NEXT")
  fireEvent.click(button("Add environment variable merge"))
  await screen.findByRole("button", { name: "NEXT" })
})

test("a failed manager save keeps the draft for retry without changing Steam", async () => {
  const api = start({ ...library, usesRunner: true, games: [] })
  api.read_runner.mockResolvedValue({
    home: "/fixture",
    ready: false,
    settings: null,
  })
  api.save_runner_catalog.mockRejectedValueOnce(
    new Error("Settings changed externally"),
  )
  await screen.findByRole("heading", { name: "All apps" })
  fireEvent.click(button(mergeNav))
  await screen.findByText("New merge")
  await screen.findByText("WINEDLLOVERRIDES")
  fillCatalog("Environment variable name", "TEST")
  fireEvent.click(button("Add environment variable merge"))
  await screen.findByText(/Settings changed externally/)
  expectBannerAction("Reload")
  expect(catalogInput("Environment variable name").value).toBe("TEST")
  expect(screen.queryByRole("button", { name: "TEST" })).toBeNull()
  fireEvent.click(button("Add environment variable merge"))
  await screen.findByText("TEST")
  await waitFor(() =>
    expect(catalogInput("Environment variable name").value).toBe(""),
  )
  expect(api.save_runner_catalog).toHaveBeenCalledTimes(2)
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
}, 15000)

test("keeps navigation mounted during page loads and ignores a cancelled app read", async () => {
  const api = start()
  const sidebar = screen.getByRole("complementary")
  const main = screen.getByRole("main")
  // The browser preview serves the favicon at this exact path, without query strings.
  const logo = () => sidebar.querySelector('img[src="/icon.svg"]')
  const brand = logo()
  expect(brand?.getAttribute("alt")).toBe("")
  const loading = () => {
    expect(screen.getByRole("complementary")).toBe(sidebar)
    expect(logo()).toBe(brand)
    expect(main.getAttribute("aria-busy")).toBe("true")
    expect(within(main).getByRole("status", { name: "Loading" })).toBeTruthy()
    expect(main.textContent).toBe("")
    expect(button("All apps").disabled).toBe(false)
    expect(button("Settings").disabled).toBe(false)
  }
  loading()
  await screen.findByText("Skylight")
  let finish!: (value: string) => void
  api.get_live_launch_options.mockReturnValueOnce(
    new Promise<string>((resolve) => {
      finish = resolve
    }),
  )
  fireEvent.click(button("Edit launch options for Skylight"))
  await waitFor(() =>
    expect(api.get_live_launch_options).toHaveBeenCalledOnce(),
  )
  loading()
  fireEvent.click(button("All apps"))
  await screen.findByRole("heading", { name: "All apps" })
  fireEvent.click(button("Edit launch options for Lighthouse"))
  await waitForOptions("-current")
  await act(async () => finish("-stale"))
  expect(editor().value).toBe("-current")
  expect(screen.getByRole("heading", { name: "Lighthouse" })).toBeTruthy()
  expect(main.getAttribute("aria-busy")).toBe("false")
  expect(screen.getByRole("complementary")).toBe(sidebar)
  expect(logo()).toBe(brand)
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("focus refreshes the filtered library once and preserves the view", async () => {
  const api = start()
  await screen.findByText("Skylight")
  fireEvent.click(button("List view"))
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Sky" } })
  const finish = pendingScan(api)
  const search = screen.getByRole<HTMLInputElement>("searchbox")
  act(() => search.focus())
  search.setSelectionRange(1, 2)
  fireEvent.focus(window)
  fireEvent.focus(window)
  await waitFor(() => expect(api.get_library).toHaveBeenCalledTimes(2))
  expect(screen.getByText("Skylight")).toBeTruthy()
  expect(screen.queryByRole("status", { name: "Loading" })).toBeNull()
  await act(async () =>
    finish({
      ...library,
      games: [{ ...game, appId: 555, name: "Skyline" }, library.games[1]],
    }),
  )
  await screen.findByText("Skyline")
  expect(screen.queryByText("Skylight")).toBeNull()
  expect(screen.queryByText("Lighthouse")).toBeNull()
  expect(button("List view").getAttribute("aria-pressed")).toBe("true")
  expect(document.activeElement).toBe(search)
  expect([search.selectionStart, search.selectionEnd]).toEqual([1, 2])
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
})

test("native focus and visible restoration keep loaded cards interactive and coalesce with manual refresh", async () => {
  const api = start(library, true)
  await screen.findByText("Lighthouse")
  api.get_library.mockClear()
  const card = button("Edit launch options for Skylight")
  const grid = card.closest("article")!.parentElement!
  const libraryPage = screen.getByRole("main").parentElement!
  expect(getComputedStyle(libraryPage).overflowAnchor).toBe("none")
  const image = grid.querySelector("img")!
  fireEvent.load(image)
  document.documentElement.scrollTop = 90
  act(() => card.focus())
  const finish = pendingScan(api)
  await act(async () => emit(TauriEvent.WINDOW_FOCUS))
  expect(api.get_library).toHaveBeenCalledOnce()
  fireEvent.focus(window)
  fireEvent.click(button("Refresh library"))
  expect(api.get_library).toHaveBeenCalledOnce()
  expect(screen.getByRole("main").getAttribute("aria-busy")).toBe("false")
  expect(button("Edit launch options for Skylight")).toBe(card)
  expect(card.disabled).toBe(false)
  expect(button("Run Skylight").disabled).toBe(false)
  expect(button("Launch options").disabled).toBe(false)
  await act(async () => finish(lighthouseFirst()))
  expect(screen.getAllByRole("article")[0].textContent).toContain("Lighthouse")
  expect(document.activeElement).toBe(card)
  expect(document.documentElement.scrollTop).toBe(90)
  expect(card.closest("article")!.querySelector("img")).toBe(image)
  expect(getComputedStyle(image).opacity).toBe("1")
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true)
  fireEvent(document, new Event("visibilitychange"))
  expect(api.get_library).toHaveBeenCalledOnce()
  hidden.mockReturnValue(false)
  await act(async () => fireEvent(document, new Event("visibilitychange")))
  expect(api.get_library).toHaveBeenCalledTimes(2)
  expect(screen.getAllByRole("article")[0].textContent).toContain("Skylight")
})

test("navigation cancels late scans and Back refreshes the restored list in place", async () => {
  const api = start()
  await screen.findByText("Skylight")
  fireEvent.click(button("List view"))
  const card = button("Edit launch options for Skylight")
  document.documentElement.scrollTop = 48
  const late = pendingScan(api)
  fireEvent.click(button("Refresh library"))
  fireEvent.click(card)
  await waitForOptions("-current")
  expect(document.documentElement.scrollTop).toBe(0)
  await act(async () => late({ ...library, activeUser: 999, games: [] }))
  expect(editor().value).toBe("-current")
  const finish = pendingScan(api)
  fireEvent.click(button("Back to apps"))
  const restored = await screen.findByRole<HTMLButtonElement>("button", {
    name: "Edit launch options for Skylight",
  })
  expect(api.get_library).toHaveBeenCalledTimes(3)
  expect(restored.disabled).toBe(false)
  expect(document.activeElement).toBe(restored)
  await act(async () => finish(lighthouseFirst()))
  expect(screen.getAllByRole("article")[0].textContent).toContain("Lighthouse")
  expect(document.documentElement.scrollTop).toBe(48)
  expect(document.activeElement).toBe(restored)
  expect(button("List view").getAttribute("aria-pressed")).toBe("true")
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("sidebar library entries refresh from management, Recipe store and either list filter", async () => {
  const api = start()
  api.read_store_json.mockResolvedValue({ status: 200, body: [] })
  await screen.findByText("Skylight")
  fireEvent.click(button("Launch options"))
  await screen.findByText("New launch option")
  fireEvent.focus(window)
  expect(api.get_library).toHaveBeenCalledOnce()
  api.get_library.mockResolvedValueOnce(lighthouseFirst())
  await act(async () => fireEvent.click(button("Steam 2")))
  expect(screen.getAllByRole("article")[0].textContent).toContain("Lighthouse")
  await act(async () => fireEvent.click(button("All apps")))
  expect(screen.getAllByRole("article")[0].textContent).toContain("Skylight")
  await act(async () => fireEvent.click(button("Steam 2")))
  expect(api.get_library).toHaveBeenCalledTimes(4)
  fireEvent.click(button("Recipe store"))
  await screen.findByText("Stores")
  fireEvent.focus(window)
  expect(api.get_library).toHaveBeenCalledTimes(4)
  api.get_library.mockResolvedValueOnce(lighthouseFirst())
  await act(async () => fireEvent.click(button("All apps")))
  expect(screen.getAllByRole("article")[0].textContent).toContain("Lighthouse")
  expect(api.get_library).toHaveBeenCalledTimes(5)
})

test("keeps both backdrops while new art loads and ignores a late image after navigation", async () => {
  start()
  await screen.findByText("Lighthouse")
  const layers = () =>
    Array.from(
      document.querySelectorAll<HTMLImageElement>(
        "aside [aria-hidden=true] > img, main [aria-hidden=true] > img:not(article img)",
      ),
    )
  const visible = () =>
    layers().filter((image) => getComputedStyle(image).opacity === "1")
  const initial = layers()
  expect(initial).toHaveLength(2)
  initial.forEach((image) => fireEvent.load(image))
  expect(visible()).toEqual(initial)
  fireEvent.click(button("Edit launch options for Lighthouse"))
  await waitForOptions("-current")
  const pending = layers().filter((image) => !initial.includes(image))
  expect(pending).toHaveLength(2)
  expect(visible()).toEqual(initial)
  fireEvent.click(button("Back to apps"))
  await screen.findByText("Lighthouse")
  pending.forEach((image) => fireEvent.load(image))
  expect(layers()).toEqual(initial)
  expect(visible()).toEqual(initial)
  fireEvent.click(button("Edit launch options for Lighthouse"))
  await waitForOptions("-current")
  layers()
    .filter((image) => !initial.includes(image))
    .forEach((image) => fireEvent.error(image))
  expect(visible()).toHaveLength(0)
})

test("focus leaves the open editor and its draft alone", async () => {
  const api = start()
  await openEditor()
  change("-keep-this")
  fireEvent.focus(window)
  expect(api.get_library).toHaveBeenCalledTimes(1)
  await waitForOptions("-keep-this")
  expect(screen.queryByRole("alertdialog")).toBeNull()
})

test("native clean close delegates once to the host and unmount removes the listener", async () => {
  const api = start(library, true)
  await openEditor()
  await requestClose()
  expect(screen.queryByRole("alertdialog")).toBeNull()
  expect(api.finish_window_close).toHaveBeenCalledTimes(1)
  expect(api["plugin:window|destroy"]).not.toHaveBeenCalled()
  cleanup()
  await requestClose()
  expect(api.finish_window_close).toHaveBeenCalledTimes(1)
})

test("reports scan failures, retries and handles an empty library", async () => {
  const api = start()
  await screen.findByText("Skylight")
  api.get_library.mockRejectedValueOnce("Cannot find the store client.")
  const refresh = button("Refresh library")
  const edit = button("Edit launch options for Skylight")
  act(() => refresh.focus())
  fireEvent.click(refresh)
  expect(screen.queryByRole("status", { name: "Loading" })).toBeNull()
  expect(edit.disabled).toBe(false)
  await screen.findByText(
    /Could not refresh the library.*Cannot find the store client/,
  )
  expect(document.activeElement).toBe(refresh)
  expect(edit.disabled).toBe(true)
  expect(button("Run Skylight").disabled).toBe(true)
  expect(button("Launch options").disabled).toBe(true)
  expect(refresh.disabled).toBe(false)
  const finish = pendingScan(api)
  fireEvent.click(refresh)
  expect(button("Edit launch options for Skylight")).toBe(edit)
  expect(edit.disabled).toBe(true)
  expect(screen.getByRole("alert")).toBeTruthy()
  await act(async () => finish({ ...library, games: [] }))
  expect(screen.queryByRole("alert")).toBeNull()
  const empty = await screen.findByText("No installed apps found")
  expect(getComputedStyle(empty).textAlign).toBe("center")
})

test("allows browsing without issuing commands for a missing account", async () => {
  const api = start({
    ...library,
    usesRunner: true,
    activeUser: 0,
    canWrite: false,
    ipcStatus: "Sign in to the store client first.",
  })
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Skylight",
    }),
  )
  await screen.findByText("Sign in to the store client first.")

  expect(editor().readOnly).toBe(true)
  expect(api.read_runner).not.toHaveBeenCalled()
  expect(api.runner_history).not.toHaveBeenCalled()
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  fireEvent.click(button("Settings"))
  const dialog = within(await screen.findByRole("dialog"))
  for (const label of [
    "Auto-manage launch options",
    "Auto-manage Non-Steam App Launch Options",
  ]) {
    const input = dialog.getByLabelText<HTMLInputElement>(label)
    expect(input.disabled).toBe(true)
    expect(input.checked).toBe(false)
  }
  expect(
    dialog.getByLabelText<HTMLInputElement>("Show commands").disabled,
  ).toBe(false)
})

test("uses the current value and account without exposing a badge or manual save", async () => {
  const api = start({ ...library, ipcConnected: true })
  await openEditor()
  expect(screen.queryByText(/Live|Account|1234|Save changes/i)).toBeNull()
  expect(screen.queryByRole("checkbox")).toBeNull()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  change("-edited")
  await waitForOptions("-edited")
  change("-edited again")
  await waitForOptions("-edited again")
  fireEvent.click(button("Back to apps"))
  await screen.findByRole("heading", { name: "All apps" })
  expect(api.save_launch_options).toHaveBeenCalledExactlyOnceWith({
    activeUser: 1234,
    appId: 100,
    launchOptions: "-edited again",
    expectedValue: "-current",
  })
  expect(document.activeElement).toBe(
    button("Edit launch options for Skylight"),
  )
})

const groupButton = (name: string) =>
  screen
    .getByText(name, { selector: "button[aria-pressed] > span" })
    .closest("button")!

const groupCount = (name: string) =>
  groupButton(name).lastElementChild?.textContent

test("places Active above Local but opens each app on Local by default", async () => {
  const api = start()
  await openEditor()
  const active = groupButton("Active")
  const local = groupButton("Local")
  expect(active.parentElement?.nextElementSibling).toBe(local.parentElement)
  expect(active.getAttribute("aria-pressed")).toBe("false")
  expect(local.getAttribute("aria-pressed")).toBe("true")
  expect(groupCount("Active")).toBe("1")
  await selectGroup("Active")
  expect(scopeHeadings()).toEqual(["Local"])
  expect(editor().value).toBe("-current")
  fireEvent.click(button("Back to apps"))
  await screen.findByRole("heading", { name: "All apps" })
  await openEditor()
  expect(groupButton("Local").getAttribute("aria-pressed")).toBe("true")
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

function expectNoGameWrites(api: ReturnType<typeof start>) {
  expect(localStorage.getItem("dlo.desktop.steam.1234")).toBeNull()
  expect(api.save_runner_catalog).not.toHaveBeenCalled()
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
}

test("Home tab saves immediately and only changes future app visits", async () => {
  const key = "dlo.desktop.preferences"
  const previous = JSON.stringify({
    launchOptionSort: "local-active",
    showCommands: true,
  })
  localStorage.setItem(key, previous)
  const api = start()
  await openEditor()
  expect(groupButton("Local").getAttribute("aria-pressed")).toBe("true")
  expect(localStorage.getItem(key)).toBe(previous)
  fireEvent.click(button("Settings"))
  const tab = await screen.findByRole("combobox", { name: "Home tab" })
  expect(tab.textContent).toBe("Local")
  fireEvent.click(tab)
  const list = within(await openListbox())
  expect(
    list.getAllByRole("option", { hidden: true }).map((row) => row.textContent),
  ).toEqual(["Local", "Active"])
  fireEvent.click(list.getByText("Active"))
  await waitFor(() => expect(tab.textContent).toBe("Active"))
  const saved = localStorage.getItem(key)!
  expect(JSON.parse(saved)).toMatchObject({
    defaultTab: "active",
    launchOptionSort: "local-active",
    showCommands: true,
  })
  fireEvent.click(button("Close settings"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(groupButton("Local").getAttribute("aria-pressed")).toBe("true")
  fireEvent.click(button("Back to apps"))
  await openEditor()
  expect(groupButton("Active").getAttribute("aria-pressed")).toBe("true")
  expect(localStorage.getItem(key)).toBe(saved)
  expectNoGameWrites(api)
})

test("the saved Home tab survives manual tab changes and reopening the app", async () => {
  const key = "dlo.desktop.preferences"
  const saved = JSON.stringify({ defaultTab: "active" })
  localStorage.setItem(key, saved)
  const api = start()
  await screen.findByRole("heading", { name: "All apps" })
  fireEvent.click(button("Settings"))
  expect(
    (await screen.findByRole("combobox", { name: "Home tab" })).textContent,
  ).toBe("Active")
  fireEvent.click(button("Close settings"))
  await openEditor()
  expect(groupButton("Active").getAttribute("aria-pressed")).toBe("true")
  fireEvent.click(groupButton("Local"))
  await waitFor(() =>
    expect(groupButton("Local").getAttribute("aria-pressed")).toBe("true"),
  )
  fireEvent.click(button("Back to apps"))
  await openEditor()
  expect(groupButton("Active").getAttribute("aria-pressed")).toBe("true")
  expect(localStorage.getItem(key)).toBe(saved)
  expectNoGameWrites(api)
})

test("keeps Active live across sources, dropdown changes, search and clearing Original", async () => {
  const mode = { name: "Video mode", valueId: "video", group: "Graphics" }
  localStorage.setItem(
    "dlo.desktop.preferences",
    JSON.stringify({ launchOptionSort: "local-active" }),
  )
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        { id: "off", name: "Windowed", off: "-windowed" },
        { id: "parent", name: "Video", group: "Graphics", on: "-video" },
        {
          ...mode,
          id: "fast",
          valueName: "Fast",
          on: "-fast",
          fallbackValue: true,
        },
        { ...mode, id: "none", valueName: "None", off: "-ignored" },
        { ...mode, id: "other", group: "Other", on: "-other" },
        { id: "global", name: "Log", enableGlobally: true, on: "-log" },
        {
          id: "named",
          name: "Log",
          group: "Tools",
          enableGlobally: true,
          on: "-tools",
        },
      ],
    }),
  )
  const api = start()
  await openEditor()
  const active = await selectGroup("Active")
  expect(scopeHeadings()).toEqual(["Local", "Global"])
  expect(groupCount("Active")).toBe("5")
  expect(screen.getAllByLabelText("Original launch options")).toHaveLength(1)
  const picker = screen.getByRole<HTMLButtonElement>("combobox")
  expect(picker.textContent).toBe("Fast")
  expect(picker.closest("li")?.textContent).toMatch(/^GraphicsVideo mode/)
  expect(screen.queryByLabelText("Video")).toBeNull()
  expect(screen.getByLabelText<HTMLInputElement>("Windowed").checked).toBe(
    false,
  )
  const logs = section("Global").getAllByLabelText("Log")
  expect(logs).toHaveLength(2)
  expect(logs[1].closest("li")?.textContent).toMatch(/^ToolsLog/)
  expect(api.save_launch_options).not.toHaveBeenCalled()
  fireEvent.click(section("Global").getByText("Tools"))
  await waitFor(() => expect(groupCount("Active")).toBe("4"))
  expect(groupCount("Tools")).toBe("0")
  expect(groupCount("Global")).toBe("1")
  expect(screen.getByLabelText("Log")).toBe(logs[0])
  await choose(picker, "None")
  await waitFor(() => expect(groupCount("Active")).toBe("3"))
  expect(screen.queryByRole("combobox")).toBeNull()
  expect(groupCount("Graphics")).toBe("0")
  searchOptions("video")
  expect(screen.getAllByRole("combobox")).toHaveLength(2)
  expect(screen.getByLabelText("Video")).toBeTruthy()
  searchOptions("   ")
  expect(active.getAttribute("aria-pressed")).toBe("true")
  expect(screen.queryByRole("combobox")).toBeNull()
  fireEvent.click(screen.getByText("Windowed"))
  await waitFor(() => expect(groupCount("Active")).toBe("2"))
  expect(screen.queryByLabelText("Windowed")).toBeNull()
  change("   ")
  await waitFor(() => expect(groupCount("Active")).toBe("1"))
  expect(scopeHeadings()).toEqual(["Global"])
  expect(screen.queryByLabelText("Original launch options")).toBeNull()
  expect(groupCount("Local")).toBe("0")
  expect(active.getAttribute("aria-pressed")).toBe("true")
})

test("distinguishes an empty Active view from a named Active group and keeps new options ungrouped", async () => {
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        { id: "debug", name: "Debug", group: "Active", on: "-debug" },
      ],
    }),
  )
  const api = start()
  api.get_live_launch_options.mockResolvedValue("")
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Skylight",
    }),
  )
  await waitForOptions("")
  const [active, named] = screen
    .getAllByText("Active", { selector: "button[aria-pressed] > span" })
    .map((label) => label.closest("button")!)
  expect(
    named.parentElement?.contains(button("Group actions for Active")),
  ).toBe(true)
  fireEvent.click(named)
  await screen.findByLabelText("Debug")
  fireEvent.click(active)
  await waitFor(() => expect(active.getAttribute("aria-pressed")).toBe("true"))
  expect(scopeHeadings()).toEqual([])
  expect(active.textContent).toBe("Active0")
  expect(screen.queryByLabelText("Debug")).toBeNull()
  expect(screen.queryByLabelText("Original launch options")).toBeNull()
  searchOptions("Debug")
  fireEvent.click(screen.getByText("Debug"))
  await waitFor(() => expect(active.textContent).toBe("Active1"))
  searchOptions("")
  expect(named.getAttribute("aria-pressed")).toBe("false")
  expect(named.textContent).toBe("Active1")
  fireEvent.click(button("Debug actions"))
  fireEvent.click(await screen.findByText("Edit"))
  const edit = within(await screen.findByRole("dialog"))
  fireEvent.click(edit.getByText("Advanced"))
  expect((await edit.findByLabelText<HTMLInputElement>("Group")).value).toBe(
    "Active",
  )
  expect(edit.queryByText("Done")).toBeNull()
  fireEvent.click(edit.getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  fireEvent.click(button("Add launch option"))
  const create = within(await screen.findByRole("dialog"))
  fireEvent.click(create.getByText("Advanced"))
  expect((await create.findByLabelText<HTMLInputElement>("Group")).value).toBe(
    "",
  )
  expect(
    create.getByLabelText<HTMLInputElement>("Enable globally").checked,
  ).toBe(false)
})

test("highlights the effective switch command and only the selected dropdown command", async () => {
  const mode = { name: "Renderer", valueId: "renderer" }
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        launchOptionFactory({ name: "Overlay", on: "  ", off: "-nohud" }),
        launchOptionFactory({
          ...mode,
          id: "vulkan",
          valueName: "Vulkan",
          on: "-vulkan",
          off: "-ignored",
        }),
        launchOptionFactory({
          ...mode,
          id: "none",
          valueName: "None",
          fallbackValue: true,
        }),
        launchOptionFactory({
          ...mode,
          id: "default",
          valueName: "Default",
          on: "  ",
        }),
      ],
    }),
  )
  start()
  await openEditor()
  const highlighted = (name: string) =>
    !!screen.getByText(name).closest("[data-checked]")
  const picker = screen.getByLabelText<HTMLButtonElement>("Renderer")
  const overlay = screen.getByLabelText<HTMLInputElement>("Overlay")
  expect(picker.textContent).toBe("None")
  expect(highlighted("Renderer")).toBe(false)
  expect(overlay.checked).toBe(false)
  expect(highlighted("Overlay")).toBe(true)
  expect(groupCount("Local")).toBe("2")
  fireEvent.click(overlay)
  await waitFor(() => expect(highlighted("Overlay")).toBe(false))
  expect(overlay.checked).toBe(true)
  expect(groupCount("Local")).toBe("1")
  await choose(picker, "Vulkan")
  await waitFor(() => expect(highlighted("Renderer")).toBe(true))
  expect(screen.queryByText(/-vulkan/)).toBeNull()
  expect(highlighted("Original launch options")).toBe(false)
  fireEvent.click(overlay)
  await waitFor(() => expect(highlighted("Overlay")).toBe(true))
  expect(groupCount("Local")).toBe("3")
  await choose(picker, "Default")
  await waitFor(() => expect(highlighted("Renderer")).toBe(false))
  expect(groupCount("Local")).toBe("2")
})

test("keeps app, tab and search activity aligned with the contributing commands", async () => {
  const mode = { name: "Preset mode", group: "Graphics", valueId: "preset" }
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        { id: "blank", name: "Blank mode", off: "  " },
        { id: "off", name: "Window mode", off: "-windowed" },
        {
          id: "shared",
          name: "Global mode",
          enableGlobally: true,
          on: "-shared",
        },
        { ...mode, id: "none", valueName: "None", off: "-ignored" },
        {
          ...mode,
          id: "fast",
          valueName: "Fast",
          fallbackValue: true,
          on: "-fast",
        },
        { id: "frame", name: "Frame mode", group: "Graphics", off: "-auto" },
      ],
    }),
  )
  const api = start()
  await screen.findByText("Lighthouse")
  expect(button("Edit launch options for Lighthouse").textContent).toBe("4")
  expect(button("Edit launch options for Skylight").textContent).toBe("5")
  await openEditor()
  expect(groupCount("Local")).toBe("2")
  expect(groupCount("Global")).toBe("1")
  expect(groupCount("Graphics")).toBe("2")
  expect(
    screen.getAllByRole("checkbox").map((el) => el.getAttribute("aria-label")),
  ).toEqual(["Window mode", "Blank mode"])
  api.preview_command.mockResolvedValue(
    "-current -windowed -shared -fast -auto",
  )
  openInlineCommand()
  await waitFor(() =>
    expect(inlinePreview().value).toBe(
      "-current -windowed -shared -fast -auto",
    ),
  )
  await selectGroup("Graphics")
  expect(screen.getByLabelText("Preset mode").textContent).toBe("Fast")
  searchOptions("mode")
  for (const name of [
    "Window mode",
    "Global mode",
    "Preset mode",
    "Frame mode",
  ]) {
    expect(screen.getByLabelText(name).closest("[data-checked]")).toBeTruthy()
  }
  expect(
    screen.getByLabelText("Blank mode").closest("[data-checked]"),
  ).toBeNull()
  expect(screen.getByLabelText<HTMLInputElement>("Frame mode").checked).toBe(
    false,
  )
  expect(section("Local").getAllByRole("combobox")).toHaveLength(1)
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

async function openClickableRows(snapshot = library) {
  localStorage.setItem(
    "dlo.desktop.preferences",
    JSON.stringify({ showCommands: true }),
  )
  const mode = { name: "Video mode", valueId: "mode", group: "Graphics" }
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        { id: "hud", name: "Video HUD", on: "-hud" },
        { id: "fps", name: "Video HUD FPS", on: "-fps" },
        { id: "log", name: "Video log", on: "-log", enableGlobally: true },
        { ...mode, id: "high", valueName: "High", on: "-high" },
        {
          ...mode,
          id: "low",
          valueName: "Low",
          on: "-low",
          fallbackValue: true,
        },
      ],
    }),
  )
  const api = start(snapshot)
  await openEditor()
  return api
}

test("extends the switch target to the card without activating from menus, selections or gutters", async () => {
  const api = await openClickableRows()
  const toggle = screen.getByLabelText<HTMLInputElement>("Video HUD")
  const card = toggle.closest('[role="group"]')!
  const command = screen.getByText("ON: -hud")
  const clicks = vi.fn()
  toggle.addEventListener("click", clicks)
  const selection = window.getSelection()!
  selection.selectAllChildren(command)
  fireEvent.click(command)
  selection.removeAllRanges()
  fireEvent.click(screen.getByText("FPS").closest("li")!)
  fireEvent.click(button("Video HUD actions"))
  fireEvent.click(await screen.findByText("Remove"))
  fireEvent.click(await screen.findByText("Cancel"))
  expect(clicks).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  for (const target of [
    screen.getByText("Video HUD"),
    command,
    card,
    toggle.closest("label")!,
  ]) {
    const before = toggle.checked
    fireEvent.click(target)
    await waitFor(() => expect(toggle.checked).toBe(!before))
  }
  expect(clicks).toHaveBeenCalledTimes(4)
  await selectGroup("Global")
  fireEvent.click(screen.getByText("Video log"))
  await waitFor(() =>
    expect(screen.getByLabelText<HTMLInputElement>("Video log").checked).toBe(
      false,
    ),
  )
})

test("opens only the clicked picker from named and cross-group rows", async () => {
  const api = await openClickableRows()
  await selectGroup("Graphics")
  const picker = screen.getByRole("combobox", { name: "Video mode" })
  for (const target of [
    screen.getByText("Video mode"),
    screen.getByText("ON: -low"),
    picker.closest('[role="group"]')!,
    picker,
  ]) {
    fireEvent.click(target)
    const popup = await openListbox()
    expect(picker.getAttribute("aria-expanded")).toBe("true")
    expect(
      within(popup).getByRole("option", { selected: true, hidden: true })
        .textContent,
    ).toBe("Low")
    fireEvent.click(picker)
    await waitFor(() =>
      expect(screen.queryByRole("listbox", { hidden: true })).toBeNull(),
    )
  }
  fireEvent.click(groupButton("Local"))
  await waitForOptions("-current")
  searchOptions("Video")
  const searchPicker = section("Local").getByRole("combobox")
  fireEvent.click(section("Local").getByText("Graphics"))
  await openListbox()
  expect(searchPicker.getAttribute("aria-expanded")).toBe("true")
  expect(searchPicker.textContent).toBe("Low")
  fireEvent.click(searchPicker)
  await waitFor(() =>
    expect(screen.queryByRole("listbox", { hidden: true })).toBeNull(),
  )
  fireEvent.click(button("Video mode actions"))
  const menu = await screen.findByRole("menu")
  expect(getComputedStyle(menu).fontFamily).toContain("Inter Variable")
  expect(within(menu).getByRole("menuitem", { name: "Edit" })).toBeTruthy()
  expect(screen.queryByRole("listbox", { hidden: true })).toBeNull()
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("opens the row's listbox and commits only the chosen value", async () => {
  const api = await openClickableRows()
  await selectGroup("Graphics")
  const trigger = screen.getByRole("combobox", { name: "Video mode" })
  fireEvent.click(screen.getByText("Video mode"))
  const popup = await openListbox()
  expect(trigger.getAttribute("aria-controls")).toBe(popup.id)
  expect(getComputedStyle(popup).fontFamily).toContain("Inter Variable")
  expect(within(popup).getAllByRole("option", { hidden: true })).toHaveLength(2)
  expect(trigger.getAttribute("aria-expanded")).toBe("true")
  expect(api.save_launch_options).not.toHaveBeenCalled()
  fireEvent.click(within(popup).getByText("High"))
  await waitFor(() => expect(trigger.textContent).toBe("High"))
  await waitFor(() => expect(api.save_launch_options).toHaveBeenCalledTimes(1))
  expect(trigger.getAttribute("aria-expanded")).toBe("false")
})

test("leaves disabled cards inert in search", async () => {
  const api = await openClickableRows({ ...library, canWrite: false })
  searchOptions("Video")
  const picker = section("Local").getByRole<HTMLButtonElement>("combobox")
  const toggle = section("Global").getByLabelText<HTMLInputElement>("Video log")
  fireEvent.click(section("Global").getByText("Video log"))
  fireEvent.click(section("Local").getByText("ON: -low"))
  expect(toggle.checked).toBe(true)
  expect(toggle.disabled).toBe(true)
  expect(picker.disabled).toBe(true)
  expect(screen.queryByRole("listbox", { hidden: true })).toBeNull()
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("updates the editor while a previous Steam write is still being verified", async () => {
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        launchOptionFactory({ name: "Alpha", on: "-alpha" }),
        launchOptionFactory({ id: "log", name: "Log", on: "-log" }),
      ],
    }),
  )
  const api = start()
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  api.save_launch_options.mockImplementationOnce(
    async ({ appId, launchOptions }) => {
      await pending
      return { appId, savedValue: launchOptions }
    },
  )
  await openEditor()
  api.preview_command.mockImplementation(async ({ settings }) =>
    settings.profiles[100].state.log
      ? "%command% -current -log"
      : "%command% -current",
  )
  openInlineCommand()
  const log = screen.getByLabelText<HTMLInputElement>("Log")
  log.focus()
  fireEvent.click(log)
  await waitFor(() => expect(api.save_launch_options).toHaveBeenCalledTimes(1))
  await waitFor(() =>
    expect(inlinePreview().value).toBe("%command% -current -log"),
  )
  expect(screen.queryByRole("status", { name: "Loading" })).toBeNull()
  expect(log.checked).toBe(true)
  expect(log.closest("[data-checked]")).toBeTruthy()
  expect(groupButton("Local").textContent).toBe("Local2")
  expect(screen.getAllByRole("listitem")[0].contains(log)).toBe(true)
  expect(document.activeElement).toBe(log)
  fireEvent.click(log)
  await waitFor(() => expect(inlinePreview().value).toBe("%command% -current"))
  expect(log.checked).toBe(false)
  expect(log.closest("[data-checked]")).toBeNull()
  expect(groupButton("Local").textContent).toBe("Local1")
  expect(screen.getAllByRole("listitem")[1].contains(log)).toBe(true)
  expect(api.save_launch_options).toHaveBeenCalledTimes(1)
  release()
  await waitFor(() =>
    expect(api.save_launch_options).toHaveBeenLastCalledWith(
      expect.objectContaining({
        expectedValue: "-current -log",
        launchOptions: "-current",
      }),
    ),
  )
})

test("uses the core for toggles and selections and only reveals commands via Settings", async () => {
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        launchOptionFactory({ name: "Intro", on: "-novid", off: "-intro" }),
        launchOptionFactory({
          id: "a",
          name: "Mode",
          valueId: "mode",
          valueName: "Low",
          on: "-low",
        }),
        launchOptionFactory({
          id: "b",
          name: "Mode",
          valueId: "mode",
          valueName: "High",
          on: "-high",
        }),
      ],
    }),
  )
  const api = start()
  await openEditor()
  const toggle = screen.getByLabelText<HTMLInputElement>("Intro")
  fireEvent.click(toggle)
  await waitFor(() => expect(toggle.checked).toBe(true))
  await choose(screen.getByLabelText("Mode"), "High")
  await waitFor(
    () =>
      expect(api.save_launch_options).toHaveBeenLastCalledWith(
        expect.objectContaining({ launchOptions: "-current -novid -high" }),
      ),
    { timeout: 2200 },
  )
  expect(screen.queryByText(/-novid|-high|-intro/)).toBeNull()
  fireEvent.click(screen.getByText("Settings"))
  fireEvent.click(await screen.findByText("Show commands"))
  fireEvent.click(button("Close settings"))
  await screen.findByText("ON: -novid")
  expect(screen.getByText("OFF: -intro")).toBeTruthy()
  expect(screen.getByText("ON: -high")).toBeTruthy()
  api.get_live_launch_options.mockResolvedValue("-current -novid -high")
  fireEvent.click(button("Back to apps"))
  await openEditor()
  expect(screen.getByText("ON: -novid")).toBeTruthy()
  expect(screen.getByLabelText("Mode").textContent).toBe("High")
})

test("creates grouped options through the shared editor and confirms removal", async () => {
  const api = start()
  await openEditor()
  fireEvent.click(button("Add launch option"))
  const modal = within(await screen.findByRole("dialog"))
  const type = async (label: string, value: string) => {
    const input = modal.getByLabelText<HTMLInputElement>(label)
    act(() => input.focus())
    fireEvent.change(input, { target: { value } })
    await waitFor(() => expect(input.value).toBe(value))
  }
  await type("Name", "Skip intro")
  await type("On command", "-novid")
  fireEvent.click(modal.getByText("Advanced"))
  await modal.findByText("Group")
  await type("Group", "Startup")
  fireEvent.click(modal.getByRole("button", { name: "Add launch option" }))
  await expectSuccessToast("Launch option added", "Skip intro has been added.")
  fireEvent.click(await screen.findByText("Startup"))
  await screen.findByText("Skip intro")
  expect(api.save_launch_options).not.toHaveBeenCalled()
  fireEvent.click(button("Skip intro actions"))
  fireEvent.click(await screen.findByText("Remove"))
  const confirmation = within(await screen.findByRole("dialog"))
  fireEvent.click(confirmation.getByRole("button", { name: "Confirm" }))
  await waitFor(() => expect(screen.queryByText("Startup")).toBeNull())
})

test("keeps per-app automatic management disabled across reopen", async () => {
  const api = start()
  await openEditor()
  fireEvent.click(button("Advanced"))
  const section = await screen.findByRole("group", {
    name: "Revert app launch options to original value",
  })
  expect(section.getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(screen.getByText(/Disable "Auto-manage/))
  await waitFor(() =>
    expect(section.getAttribute("aria-disabled")).toBe("false"),
  )
  expect(button("Revert").disabled).toBe(false)
  fireEvent.click(screen.getByText("Local"))
  const notice = await screen.findByText(
    "Auto-manage launch options is off and the DLO command is not present in the app's launch options.",
  )
  const toolbar = button("Add launch option").parentElement!
  expect(getComputedStyle(toolbar.parentElement!).gap).toBe(
    "var(--chakra-spacing-6)",
  )
  expect(toolbar.nextElementSibling?.contains(notice)).toBe(true)
  const rows = toolbar.nextElementSibling!.nextElementSibling!
  expect(rows.contains(editor())).toBe(true)
  expect(getComputedStyle(rows).gap).toBe("var(--chakra-spacing-2)")
  change("-inactive")
  await waitForOptions("-inactive")
  fireEvent.click(button("Back to apps"))
  await screen.findByRole("heading", { name: "All apps" })
  expect(api.save_launch_options).not.toHaveBeenCalled()
  fireEvent.click(button("Edit launch options for Skylight"))
  await waitForOptions("-inactive")
  await screen.findByText(
    "Auto-manage launch options is off and the DLO command is not present in the app's launch options.",
  )
})

test("keeps the details position on successful edits and reveals each failed save", async () => {
  const api = start()
  await openEditor()
  const root = document.documentElement
  root.scrollTop = 360
  change("-first")
  await waitFor(() => expect(api.save_launch_options).toHaveBeenCalledOnce())
  expect(root.scrollTop).toBe(360)

  api.save_launch_options.mockRejectedValueOnce("Permission denied")
  change("-failed")
  await screen.findByText(/Permission denied/, {}, { timeout: 2500 })
  expect(root.scrollTop).toBe(0)

  root.scrollTop = 320
  api.save_launch_options.mockRejectedValueOnce("Permission denied")
  change("-failed-again")
  await waitFor(() => expect(api.save_launch_options).toHaveBeenCalledTimes(3))
  await waitFor(() => expect(root.scrollTop).toBe(0))

  root.scrollTop = 280
  change("-retry")
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  expect(api.save_launch_options).toHaveBeenCalledTimes(4)
  expect(root.scrollTop).toBe(280)
})

test("reloads after a Steam conflict without overwriting an outside edit", async () => {
  const api = start()
  api.save_launch_options.mockRejectedValueOnce(
    "Launch options changed externally",
  )
  await openEditor()
  change("-changed")
  await screen.findByText(
    /Launch options changed externally/,
    {},
    { timeout: 2500 },
  )
  api.get_live_launch_options.mockResolvedValue("-outside")
  expectBannerAction("Reload")
  fireEvent.click(button("Reload"))
  await waitForOptions("-outside")
  expect(api.save_launch_options).toHaveBeenCalledTimes(1)
})

test("native close waits for the last edit to reach Steam", async () => {
  const api = start(library, true)
  let finish!: () => void
  api.save_launch_options.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ appId: 100, savedValue: "-last" })
      }),
  )
  await openEditor()
  change("-last")
  await waitForOptions("-last")
  await requestClose()
  await waitFor(() => expect(api.save_launch_options).toHaveBeenCalled())
  expect(api.finish_window_close).not.toHaveBeenCalled()
  await act(async () => finish())
  await waitFor(() => expect(api.finish_window_close).toHaveBeenCalledTimes(1))
})

test.each(["save", "reject"])(
  "native close waits for settings queued behind a Steam write (%s)",
  async (outcome) => {
    localStorage.setItem(
      "dlo.desktop.preferences",
      JSON.stringify({ autoManageByScope: { "steam-non-steam": true } }),
    )
    const api = start({ ...library, usesRunner: true, games: [shortcut] }, true)
    let settings: string | null = null
    api.read_runner.mockImplementation(async () => ({
      home: "C:\\Test",
      activeUser: library.activeUser,
      windowsCommand: '"C:\\Test\\.dlo\\run.cmd" %command%',
      settings,
      ready: true,
    }))
    api.save_runner_settings.mockImplementation(async ({ change }) => {
      settings = change.settings
    })
    let releaseSteam!: () => void
    api.save_launch_options.mockImplementation(
      async ({ appId, launchOptions }) => {
        await new Promise<void>((resolve) => {
          releaseSteam = resolve
        })
        return { appId, savedValue: launchOptions }
      },
    )
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Edit launch options for Orbit",
      }),
    )
    await waitForOptions("-current")
    change("-first")
    await waitFor(() => expect(api.save_launch_options).toHaveBeenCalledOnce())
    await requestClose()

    let releaseSettings!: () => void
    api.save_runner_settings.mockImplementationOnce(async ({ change }) => {
      await new Promise<void>((resolve) => {
        releaseSettings = resolve
      })
      if (outcome === "reject") throw new Error("Write refused")
      settings = change.settings
    })
    change("-second")
    await waitForOptions("-second")
    expect(api.save_runner_settings).toHaveBeenCalledOnce()
    await act(async () => releaseSteam())
    expect(api.save_runner_settings).toHaveBeenCalledTimes(2)
    expect(api.finish_window_close).not.toHaveBeenCalled()
    await act(async () => releaseSettings())
    if (outcome === "reject") {
      expect(api.cancel_window_close).toHaveBeenCalledOnce()
      expect(api.finish_window_close).not.toHaveBeenCalled()
      expect(api.save_launch_options).toHaveBeenCalledOnce()
      expect(editor().value).toBe("-second")
      fireEvent.click(button("Retry"))
      await requestClose()
    }
    await waitFor(() =>
      expect(api.save_launch_options).toHaveBeenCalledTimes(2),
    )
    expect(api.save_launch_options).toHaveBeenLastCalledWith(
      expect.objectContaining({
        expectedValue: "-first",
        launchOptions: "-second",
        expectedSettings: settings,
      }),
    )
    expect(api.finish_window_close).not.toHaveBeenCalled()
    await act(async () => releaseSteam())
    expect(api.finish_window_close).toHaveBeenCalledOnce()
    expect(api.save_runner_settings).toHaveBeenCalledTimes(
      outcome === "reject" ? 3 : 2,
    )
    expect(api.save_launch_options).toHaveBeenCalledTimes(2)
  },
)

test("allows retry after a failed Steam read", async () => {
  const api = start()
  api.get_live_launch_options.mockRejectedValueOnce("Unavailable")
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Skylight",
    }),
  )
  await screen.findByText(/Unavailable/)
  fireEvent.click(button("Reload"))
  await waitForOptions("-current")
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("uses the plugin hierarchy and active-first sorting, including hidden command text", async () => {
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        launchOptionFactory({ name: "Alpha", on: "-a" }),
        launchOptionFactory({ name: "Tools", on: "-tools" }),
        launchOptionFactory({ name: "Tools FPS", on: "-fps" }),
      ],
    }),
  )
  start()
  await openEditor()
  const names = () =>
    screen
      .getAllByRole("checkbox")
      .map((input) => input.getAttribute("aria-label"))
  expect(names()).toEqual(["Alpha", "Tools", "FPS"])
  fireEvent.click(screen.getByLabelText("FPS"))
  await waitFor(() => expect(names()).toEqual(["Tools", "FPS", "Alpha"]))
  expect(screen.queryByText(/-fps/)).toBeNull()
  fireEvent.click(screen.getByText("Settings"))
  fireEvent.click(await screen.findByText("Enable hierarchy display"))
  await choose(
    screen.getByRole("combobox", { name: "Sort launch options" }),
    "Local - Alphabetical",
  )
  fireEvent.click(button("Close settings"))
  await waitFor(() => expect(names()).toEqual(["Alpha", "Tools", "Tools FPS"]))
})

test.each([
  { original: "", manual: false },
  { original: "", manual: true },
  { original: '  env NAME="a b" %command%\n--flag  ', manual: false },
  { original: "-novid", manual: true },
])(
  "Advanced shows the exact runner and Original $original with manual control $manual",
  async ({ original, manual }) => {
    const api = start({ ...library, usesRunner: true })
    const runner = "~/.dlo/run %command%"
    api.get_live_launch_options.mockResolvedValue(runner)
    api.read_runner.mockResolvedValue({
      home: "/home/test",
      ready: true,
      settings: JSON.stringify({
        profiles: {
          "100": {
            originalLaunchOptions: original,
            disableAutoManageLaunchOptions: manual,
          },
        },
      }),
    })
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Edit launch options for Skylight",
      }),
    )
    await screen.findByLabelText("Original launch options")
    fireEvent.click(button("Advanced"))
    const current = await screen.findByLabelText<HTMLTextAreaElement>("Current")
    const saved = screen.getByLabelText<HTMLTextAreaElement>("Original")
    expect(current).toBeInstanceOf(HTMLTextAreaElement)
    expect(current.readOnly).toBe(true)
    expect(current.value).toBe(runner)
    expect(saved).toBeInstanceOf(HTMLTextAreaElement)
    expect(saved.readOnly).toBe(true)
    expect(saved.value).toBe(original)
    if (!original) expect(saved.placeholder).toBe("(empty)")
    const action = button(original ? "Revert" : "Reset")
    const section = screen.getByRole("group", {
      name: original
        ? "Revert app launch options to original value"
        : "Reset app launch options to empty value",
    })
    expect(section.getAttribute("aria-disabled")).toBe(String(!manual))
    expect(action.disabled).toBe(!manual)
    if (!manual) {
      expect(getComputedStyle(section).opacity).toBe("0.5")
      expect(getComputedStyle(action).opacity).toBe("1")
    }
    expect(section.contains(action)).toBe(true)
    expect(within(section).getAllByRole("textbox")).toEqual([current, saved])
    expect(current.disabled).toBe(false)
    expect(saved.disabled).toBe(false)
    expect(button("Backups actions").disabled).toBe(false)
    const parent = screen.getByText(/Disable "Auto-manage/).closest("li")!
    expect(action.closest("li")!.parentElement?.closest("li")).toBe(parent)
    expect(button("Backups actions").closest("li")!.parentElement).toBe(
      parent.parentElement,
    )
    expect(saved.rows).toBe(2)
    expect(getComputedStyle(saved).overflowY).toBe("auto")
    expect(api.save_runner_settings).not.toHaveBeenCalled()
    expect(api.save_launch_options).not.toHaveBeenCalled()
  },
)

function trackResizes() {
  const observers = new Map<Element, () => void>()
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: () => void) {}
      observe(target: Element) {
        observers.set(target, this.callback)
      }
      disconnect() {
        for (const [target, callback] of observers)
          if (callback === this.callback) observers.delete(target)
      }
    },
  )
  return observers
}

test("backup menus keep raw commands and confirm deletion of only the requested entry", async () => {
  const key = "dlo.desktop.steam.1234.backups.100"
  const rows = [
    { id: "latest", date: "2026-03-10T12:01:00Z", command: "" },
    {
      id: "older",
      date: "2026-03-09T12:01:00Z",
      command: '  NAME="a b" %command%\n-long  ',
    },
  ]
  localStorage.setItem(key, JSON.stringify(rows))
  const api = start()
  const observers = trackResizes()
  // jsdom does not resolve Chakra's layered border widths for autosizing.
  render(
    <style>{"textarea { box-sizing: border-box; border: 1px solid }"}</style>,
  )
  await openEditor()
  fireEvent.click(button("Advanced"))
  fireEvent.click(
    await screen.findByRole("button", { name: "Backups actions" }),
  )
  fireEvent.click(await screen.findByText("Show"))
  const modal = within(await screen.findByRole("dialog"))
  expect(modal.queryByText("Done")).toBeNull()
  expect(modal.queryByText("Restore")).toBeNull()
  const [latest, older] = rows.map((row) => new Date(row.date).toLocaleString())
  const empty = await modal.findByLabelText<HTMLTextAreaElement>(latest)
  expect(empty.value).toBe("")
  expect(empty.placeholder).toBe("(empty)")
  const field = modal.getByLabelText<HTMLTextAreaElement>(older)
  const trigger = modal.getByLabelText(`Backup actions for ${older}`)
  expect(trigger.parentElement).toBe(field.parentElement)
  expect(getComputedStyle(field.parentElement!).alignItems).toBe("flex-start")
  expect(getComputedStyle(trigger).marginTop).toMatch(/^(0px)?$/)
  expect(field.readOnly).toBe(true)
  expect(field.value).toBe(rows[1].command)
  expect(empty.rows).toBe(1)
  expect(field.rows).toBe(1)
  expect(getComputedStyle(field).overflowY).toBe("hidden")
  // jsdom has no layout. Simulate wrapping at two different dialog widths.
  for (const height of [320, 80]) {
    Object.defineProperty(field, "scrollHeight", {
      value: height,
      configurable: true,
    })
    observers.get(field)!()
    await waitFor(() => expect(field.style.height).toBe(height + 2 + "px"))
  }
  const request = async () => {
    fireEvent.click(trigger)
    const menu = within(await modal.findByRole("menu", { hidden: true }))
    fireEvent.click(menu.getByText("Delete"))
    return within(
      await screen.findByRole("dialog", {
        name: "Delete original launch options backup",
      }),
    )
  }
  const prompt = await request()
  fireEvent.click(prompt.getByText("Cancel"))
  await waitFor(() =>
    expect(
      screen.queryByText("Delete original launch options backup"),
    ).toBeNull(),
  )
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(rows)
  const confirmed = await request()
  fireEvent.click(confirmed.getByRole("button", { name: "Delete" }))
  await waitFor(() => expect(modal.queryByLabelText(older)).toBeNull())
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual([rows[0]])
  fireEvent.click(modal.getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("deleting all backups names the current app in the success toast", async () => {
  const key = "dlo.desktop.steam.1234.backups.100"
  localStorage.setItem(
    key,
    JSON.stringify([
      { id: "latest", date: "2026-03-10T12:01:00Z", command: "-old" },
    ]),
  )
  const api = start()
  await openEditor()
  fireEvent.click(button("Advanced"))
  fireEvent.click(
    await screen.findByRole("button", { name: "Backups actions" }),
  )
  fireEvent.click(await screen.findByText("Delete all"))
  const prompt = within(
    await screen.findByRole("dialog", {
      name: "Delete original launch options backups",
    }),
  )
  expect(
    screen.queryByText("Deleted original launch options backups"),
  ).toBeNull()
  fireEvent.click(prompt.getByRole("button", { name: "Delete" }))
  await expectSuccessToast(
    "Deleted original launch options backups",
    "All original launch options backups for Skylight have been deleted.",
  )
  expect(localStorage.getItem(key)).toBeNull()
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("restores the original command from a single backup after multiple keystrokes", async () => {
  const api = start()
  await openEditor()
  change("-start")
  await waitForOptions("-start")
  change("-finished")
  await waitForOptions("-finished")
  await waitFor(
    () => expect(api.save_launch_options).toHaveBeenCalledTimes(1),
    { timeout: 2500 },
  )
  fireEvent.click(button("Advanced"))
  fireEvent.click(
    await screen.findByRole("button", { name: "Backups actions" }),
  )
  fireEvent.click(await screen.findByText("Show"))
  const modal = within(await screen.findByRole("dialog"))
  await modal.findByDisplayValue("-current")
  expect(modal.queryByDisplayValue("-start")).toBeNull()
  fireEvent.click(modal.getByLabelText(/^Backup actions for /))
  fireEvent.click(await modal.findByText("Restore"))
  await screen.findByText("Backup restored")
  await waitFor(
    () =>
      expect(api.save_launch_options).toHaveBeenCalledWith({
        activeUser: 1234,
        appId: 100,
        launchOptions: "-current",
        expectedValue: "-finished",
      }),
    { timeout: 3000 },
  )
})

test("prevents Run after failed verification and rereads the Steam value", async () => {
  const api = start()
  await openEditor()
  api.save_launch_options.mockResolvedValueOnce({
    appId: 100,
    savedValue: "-unexpected",
  })
  change("-new")
  await waitForOptions("-new")
  fireEvent.click(button("Run"))
  await screen.findByText(/The client returned a different value/)
  expect(api.run_app).not.toHaveBeenCalled()
  fireEvent.click(button("Reload"))
  await waitForOptions("-current")
})

test("Windows managed games show and copy the runner result without applying it or saving the profile", async () => {
  const api = start({ ...library, usesRunner: true }, true)
  const home = "C:\\Users\\Alex Smith"
  const windowsCommand = '"' + home + '\\.dlo\\run.cmd" %command%'
  const profile = {
    state: { install: true },
    originalLaunchOptions: "-old",
    disableAutoManageLaunchOptions: true,
  }
  const option = launchOptionFactory({
    id: "install",
    name: "Install",
    on: "SteamDeck=0 ~/.dlor/run dlor-optiscaler install -- %command%",
  })
  api.read_runner.mockResolvedValue({
    activeUser: library.activeUser,
    home,
    windowsCommand,
    ready: true,
    settings: JSON.stringify({
      profiles: { 100: profile, 201: { originalLaunchOptions: "-private" } },
      launchOptions: [option],
      environmentVariableMerges: [],
      extra: "unrelated",
    }),
  })
  api.get_live_launch_options.mockResolvedValue(windowsCommand)
  const python = '"' + home + '\\.dlo\\python\\python.exe"'
  const script = '"' + home + '\\.dlor\\run.py"'
  const command =
    "STEAMDECK=0 " +
    python +
    " -IB " +
    script +
    " dlor-optiscaler install -- %command% -old"
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  })
  api.preview_command.mockResolvedValue(command)
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Skylight",
    }),
  )
  await waitForOptions("-old")
  expect(api.preview_command).not.toHaveBeenCalled()
  fireEvent.click(button("Current launch command"))
  const pretty = await screen.findByRole("region", {
    name: "Launch command preview",
  })
  expect(
    Array.from(pretty.querySelectorAll("li"), (row) =>
      Array.from(row.children, (node) => node.textContent),
    ),
  ).toEqual([
    ["env", "STEAMDECK=0"],
    ["command", python],
    ["argument", "-IB"],
    ["argument", script],
    ["argument", "dlor-optiscaler"],
    ["argument", "install"],
    ["separator", "--"],
    ["Default", "%command%"],
    ["argument", "-old"],
  ])
  fireEvent.click(screen.getByRole("radio", { name: "Inline" }))
  await waitFor(() => expect(inlinePreview().value).toBe(command))
  fireEvent.click(button("Copy to clipboard"))
  await screen.findByText("Copied to clipboard")
  expect(writeText).toHaveBeenCalledExactlyOnceWith(command)
  expect(api.preview_command).toHaveBeenCalledExactlyOnceWith({
    appId: 100,
    settings: {
      profiles: { 100: profile },
      launchOptions: [option],
      environmentVariableMerges: [],
    },
  })
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  expect(api.runner_history).not.toHaveBeenCalled()
})

test("hiding the command discards late results and Retry reloads only the preview", async () => {
  const api = start()
  let release!: (value: string) => void
  api.preview_command
    .mockReturnValueOnce(
      new Promise<string>((resolve) => {
        release = resolve
      }),
    )
    .mockRejectedValueOnce("unavailable")
    .mockResolvedValueOnce("%command% -recovered")
  await openEditor()
  openInlineCommand()
  await waitFor(() => expect(api.preview_command).toHaveBeenCalledOnce())
  fireEvent.click(button("Current launch command"))
  fireEvent.click(button("Current launch command"))
  await screen.findByText("Failed to load launch command")
  await act(async () => release("-stale"))
  expect(screen.queryByLabelText("Launch command preview")).toBeNull()
  expect(screen.queryByLabelText("Copy to clipboard")).toBeNull()
  fireEvent.click(button("Retry"))
  expect(
    screen.getByRole("status", { name: "Preparing launch command" }),
  ).toBeTruthy()
  expect(screen.queryByText("Loading...")).toBeNull()
  await waitFor(() =>
    expect(inlinePreview().value).toBe("%command% -recovered"),
  )
  expect(api.preview_command).toHaveBeenCalledTimes(3)
  expect(api.get_live_launch_options).toHaveBeenCalledOnce()
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  expect(localStorage.getItem("dlo.desktop.steam.1234")).toBeNull()
})

test("previews inherited commands before editing without saving a profile or overwriting Steam", async () => {
  const key = "dlo.desktop.steam.1234"
  const saved = JSON.stringify({
    launchOptions: [
      { id: "hud", name: "HUD", on: "HUD=1", enableGlobally: true },
      {
        id: "low",
        name: "Mode",
        group: "Graphics",
        valueId: "mode",
        on: "-low",
        enableGlobally: true,
      },
      {
        id: "high",
        name: "Mode",
        group: "Graphics",
        valueId: "mode",
        on: "-high",
      },
    ],
  })
  localStorage.setItem(key, saved)
  const api = start()
  api.get_live_launch_options.mockResolvedValueOnce("")
  api.preview_command.mockImplementation(async ({ appId, settings }) =>
    appId === 201
      ? "HUD=1 %command% -low"
      : settings.launchOptions[2].enableGlobally
        ? "HUD=1 %command% -current -high"
        : "HUD=1 %command% -current -low",
  )
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Lighthouse",
    }),
  )
  await waitForOptions("")
  openInlineCommand()
  const command = () => inlinePreview().value
  await waitFor(() => expect(command()).toBe("HUD=1 %command% -low"))
  fireEvent.click(button("Back to apps"))
  await openEditor()
  await waitFor(() => expect(command()).toBe("HUD=1 %command% -current -low"))
  expect(localStorage.getItem(key)).toBe(saved)
  expect(api.save_launch_options).not.toHaveBeenCalled()
  await selectGroup("Advanced")
  for (const name of [
    "Apply DLO command for this app",
    "Revert app launch options to original value",
  ]) {
    const section = within(screen.getByRole("group", { name }))
    const current = section.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Current",
    })
    expect(current.readOnly).toBe(true)
    expect(current.value).toBe("-current")
  }
  await selectGroup("Graphics")
  await choose(screen.getByLabelText("Mode"), "-high")
  await waitFor(() => expect(command()).toBe("HUD=1 %command% -current -high"))
  fireEvent.click(button("Back to apps"))
  await screen.findByText("Lighthouse")
  expect(api.save_launch_options).toHaveBeenCalledExactlyOnceWith({
    activeUser: 1234,
    appId: 100,
    expectedValue: "-current",
    launchOptions: "HUD=1 %command% -current -high",
  })
})

test("previews saved opt-outs without duplicating the original and uses Steam when management is disabled", async () => {
  const key = "dlo.desktop.steam.1234"
  const saved = JSON.stringify({
    launchOptions: [
      { id: "hud", name: "HUD", on: "-hud", enableGlobally: true },
      { id: "skip", name: "Skip", on: "-skip", enableGlobally: true },
    ],
    profiles: {
      100: { originalLaunchOptions: "-current", state: { hud: false } },
      201: {
        originalLaunchOptions: "-draft",
        disableAutoManageLaunchOptions: true,
      },
    },
  })
  localStorage.setItem(key, saved)
  localStorage.setItem(key + ".applied.100", "-current -skip")
  localStorage.setItem(key + ".applied.201", "-live")
  const api = start()
  api.get_live_launch_options
    .mockResolvedValueOnce("-current -skip")
    .mockResolvedValueOnce("-live")
  api.preview_command.mockResolvedValue("-current -skip")
  await openEditor()
  openInlineCommand()
  await waitFor(() => expect(inlinePreview().value).toBe("-current -skip"))
  expect(api.preview_command.mock.lastCall![0].settings.profiles).toEqual({
    100: { originalLaunchOptions: "-current", state: { hud: false } },
  })
  fireEvent.click(button("Back to apps"))
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Lighthouse",
    }),
  )
  await waitForOptions("-draft")
  expect(inlinePreview().value).toBe("-live")
  expect(api.preview_command).toHaveBeenCalledOnce()
  expect(localStorage.getItem(key)).toBe(saved)
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("shows the find shortcut only on the empty main search and respects dialogs", async () => {
  start()
  await openEditor()
  const search = screen.getByLabelText("Search launch options and presets")
  const groups = screen.getByLabelText("Search groups")
  expect(search.getAttribute("aria-keyshortcuts")).toBe("Control+f Meta+f")
  expect(groups.hasAttribute("aria-keyshortcuts")).toBe(false)
  expect(screen.getByText("Ctrl").parentElement?.textContent).toBe("Ctrl+F")
  groups.focus()
  fireEvent.keyDown(groups, { key: "f", ctrlKey: true })
  expect(document.activeElement).toBe(search)
  searchOptions("Original")
  expect(screen.queryByText("Ctrl")).toBeNull()
  searchOptions("")
  expect(screen.getByText("Ctrl")).toBeTruthy()
  fireEvent.click(button("Add launch option"))
  const dialog = within(await screen.findByRole("dialog"))
  const cancel = dialog.getByRole("button", { name: "Cancel" })
  cancel.focus()
  expect(fireEvent.keyDown(cancel, { key: "f", ctrlKey: true })).toBe(true)
  expect(document.activeElement).toBe(cancel)
})

test.each([
  ["Active", "Windowed"],
  ["Local", "Windowed"],
  ["Global", "Overlay"],
  ["Graphics", "Texture quality"],
  ["Hidden", "Logging"],
])(
  "reselecting %s clears both searches and restores its rows",
  async (tab, row) => {
    localStorage.setItem(
      "dlo.desktop.steam.1234",
      JSON.stringify({
        launchOptions: [
          { id: "window", name: "Windowed", off: "-windowed" },
          { id: "hud", name: "Overlay", enableGlobally: true, on: "-hud" },
          { id: "texture", name: "Texture quality", group: "Graphics" },
          { id: "log", name: "Logging" },
        ],
        hiddenLaunchOptions: ["option:log"],
      }),
    )
    const api = start()
    await openEditor()
    const selected = await selectGroup(tab)
    const groups = screen.getByLabelText<HTMLInputElement>("Search groups")
    const search = screen.getByLabelText<HTMLInputElement>(
      tab === "Hidden"
        ? "Search launch options"
        : "Search launch options and presets",
    )
    expect(screen.getByText(row)).toBeTruthy()
    fireEvent.change(search, { target: { value: "absent" } })
    expect(screen.queryByText(row)).toBeNull()
    fireEvent.change(groups, { target: { value: tab } })
    expect(search.value).toBe("absent")
    expect(document.querySelectorAll("[data-group-tab]")).toHaveLength(1)
    selected.focus()
    fireEvent.click(selected)
    expect(search.value).toBe("")
    expect(groups.value).toBe("")
    expect(screen.getByText(row)).toBeTruthy()
    expect(groupButton("Active")).toBeTruthy()
    expect(document.activeElement).toBe(selected)
    document.documentElement.scrollTop = 90
    fireEvent.click(selected)
    expect(document.documentElement.scrollTop).toBe(90)
    expect(api.save_launch_options).not.toHaveBeenCalled()
  },
)

test("reselecting Presets restores cached presets without remounting or refreshing", async () => {
  const api = start()
  mockQualityPreset(api)
  await openEditor()
  const selected = await selectGroup("Presets")
  await screen.findByLabelText("Use Quality")
  const reads = api.read_store_json.mock.calls.length
  const search = screen.getByLabelText<HTMLInputElement>("Search presets")
  const groups = screen.getByLabelText<HTMLInputElement>("Search groups")
  fireEvent.change(search, { target: { value: "absent" } })
  fireEvent.change(groups, { target: { value: "local" } })
  expect(screen.getByText("No matching presets.")).toBeTruthy()
  selected.focus()
  fireEvent.click(selected)
  expect(screen.getByLabelText("Search presets")).toBe(search)
  expect(search.value).toBe("")
  expect(groups.value).toBe("")
  expect(button("Use Quality")).toBeTruthy()
  expect(document.activeElement).toBe(selected)
  expect(api.read_store_json).toHaveBeenCalledTimes(reads)
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("keeps the document at the end as the anchored preview resizes and resets scrolling on tab changes", async () => {
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [launchOptionFactory({ name: "Overlay" })],
    }),
  )
  start()
  const observers = trackResizes()
  await openEditor()
  const disclosure = button("Current launch command")
  const panel = disclosure.parentElement!
  const page = panel.previousElementSibling as HTMLElement
  const stack = page.firstElementChild!
  expect(getComputedStyle(page).overflowY).not.toBe("auto")
  expect(getComputedStyle(stack).maxWidth).toBe("720px")
  const search = screen.getByLabelText("Search launch options and presets")
  const header = search.closest("header")!
  expect(getComputedStyle(header).position).toBe("sticky")
  expect(header.contains(button("Add launch option"))).toBe(true)
  vi.spyOn(header, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 660, 72),
  )
  observers.get(header)!()
  const root = document.documentElement
  expect(root.style.getPropertyValue("--toolbar-height")).toBe("72px")
  expect(stack.contains(search)).toBe(true)
  expect(stack.contains(screen.getByLabelText("Overlay"))).toBe(true)
  expect(page.contains(button("Run"))).toBe(false)
  root.scrollTop = 140
  fireEvent.keyDown(window, { key: "f", ctrlKey: true })
  expect(document.activeElement).toBe(search)
  expect(root.scrollTop).toBe(140)
  const size = vi.spyOn(panel, "getBoundingClientRect")
  function resize(height: number) {
    size.mockReturnValue(new DOMRect(0, 0, 660, height))
    observers.get(panel)!()
    expect(page.style.getPropertyValue("--command-height")).toBe(height + "px")
  }
  resize(42)
  vi.spyOn(root, "clientHeight", "get").mockReturnValue(500)
  const scrollHeight = vi
    .spyOn(root, "scrollHeight", "get")
    .mockReturnValue(800)
  root.scrollTop = 300
  fireEvent.scroll(window)
  fireEvent.click(disclosure)
  const mode = (name: string) =>
    screen.getByRole<HTMLInputElement>("radio", { name })
  expect(mode("Pretty").checked).toBe(true)
  scrollHeight.mockReturnValue(973)
  resize(214.8)
  expect(root.scrollTop).toBe(473)
  fireEvent.click(mode("Inline"))
  await waitFor(() => expect(mode("Inline").checked).toBe(true))
  scrollHeight.mockReturnValue(896)
  resize(138)
  expect(root.scrollTop).toBe(396)
  await selectGroup("Advanced")
  expect(root.scrollTop).toBe(0)
  expect(root.style.getPropertyValue("--toolbar-height")).toBe("")
  expect(observers.has(panel)).toBe(false)
  expect(screen.queryByText("Current launch command")).toBeNull()
  await selectGroup("Local")
  expect(button("Current launch command").getAttribute("aria-expanded")).toBe(
    "true",
  )
  expect(observers.has(button("Current launch command").parentElement!)).toBe(
    true,
  )
  expect(mode("Inline").checked).toBe(true)
})

test("remembers the current command disclosure across apps and restarts", async () => {
  const api = start()
  await openEditor()
  const disclosure = () => button("Current launch command")
  expect(disclosure().getAttribute("aria-expanded")).toBe("false")
  openInlineCommand()
  await waitFor(() => expect(inlinePreview().value).toBe("-current"))
  fireEvent.click(button("Back to apps"))
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Lighthouse",
    }),
  )
  await waitForOptions("-current")
  expect(disclosure().getAttribute("aria-expanded")).toBe("true")
  fireEvent.click(disclosure())
  expect(api.save_launch_options).not.toHaveBeenCalled()
  cleanup()
  start()
  await openEditor()
  expect(disclosure().getAttribute("aria-expanded")).toBe("false")
})

test("keeps nested siblings together and removes disconnected branches when filtering", async () => {
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        "Tools",
        "Tools CPU",
        "Tools CPU Temperature",
        "Tools FPS",
        "Other",
      ].map((name) => launchOptionFactory({ name })),
    }),
  )
  start()
  await openEditor()
  const row = (name: string) => screen.getByText(name).closest("li")!
  expect(row("CPU").parentElement).toBe(row("FPS").parentElement)
  expect(row("Temperature").parentElement?.closest("li")).toBe(row("CPU"))
  expect(row("CPU").parentElement?.closest("li")).toBe(row("Tools"))
  expect(row("Tools").contains(row("Other"))).toBe(false)
  fireEvent.change(screen.getByLabelText("Search launch options and presets"), {
    target: { value: "Temperature" },
  })
  expect(row("Temperature").parentElement?.closest("li")).toBeNull()
  expect(screen.getAllByRole("listitem")).toHaveLength(1)
})

test("keeps the built-in Hidden last in filtered groups and distinct from a named Hidden group", async () => {
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        launchOptionFactory({ name: "Overlay", group: "Hidden" }),
        launchOptionFactory({ name: "Zoom", group: "Video" }),
      ],
    }),
  )
  start()
  await openEditor()
  const groups = screen.getByLabelText("Search groups")
  const tabs = () =>
    Array.from(document.querySelectorAll<HTMLButtonElement>("[data-group-tab]"))
  expect(tabs().map((tab) => tab.querySelector("span")?.textContent)).toEqual([
    "Active",
    "Local",
    "Global",
    "Hidden",
    "Video",
    "Hidden",
  ])
  const named = button("Hidden group 0")
  const hidden = button("Hidden0")
  expect(named.nextElementSibling).toBe(button("Group actions for Hidden"))
  expect(hidden.querySelector(".lucide-eye-off")).toBeTruthy()
  expect(hidden.parentElement?.parentElement?.lastElementChild).toBe(
    hidden.parentElement,
  )
  expect(
    hidden.parentElement?.parentElement?.nextElementSibling?.firstElementChild,
  ).toBe(button("Presets"))
  fireEvent.change(groups, { target: { value: "video" } })
  expect(tabs()).toEqual([button("Video0")])
  clearSearch(groups)
  fireEvent.change(groups, { target: { value: " hiDD " } })
  expect(tabs()).toEqual([button("Hidden group 0"), button("Hidden0")])
  fireEvent.click(button("Hidden group 0"))
  await screen.findByLabelText("Overlay")
  expect(tabs()).toHaveLength(6)
  const builtIn = button("Hidden0")
  builtIn.focus()
  fireEvent.click(builtIn)
  await screen.findByText("No hidden launch options.")
  expect(document.activeElement).toBe(builtIn)
  expect(screen.queryByLabelText("Overlay")).toBeNull()
  expect(button("Hidden group 0").getAttribute("aria-pressed")).toBe("false")
})

test("Hidden searches only hidden options across groups and resets on clear, tab and app changes", async () => {
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        launchOptionFactory({ id: "fps", name: "FPS", group: "Graphics" }),
        launchOptionFactory({ id: "log", name: "Log" }),
        launchOptionFactory({ name: "Quality" }),
      ],
      hiddenLaunchOptions: ["option:fps", "option:log"],
    }),
  )
  const api = start()
  mockQualityPreset(api)
  await openEditor()
  await selectGroup("Hidden")
  expect(screen.getByText("FPS").previousElementSibling?.textContent).toBe(
    "Graphics",
  )
  expect(screen.getByText("Log").previousElementSibling).toBeNull()
  const field = () =>
    screen.getByRole<HTMLInputElement>("searchbox", {
      name: "Search launch options",
    })
  const search = field()
  expect(getComputedStyle(search.closest("header")!).position).toBe("sticky")
  expect(search.getAttribute("aria-keyshortcuts")).toBe("Control+f Meta+f")
  fireEvent.keyDown(window, { key: "f", metaKey: true })
  expect(document.activeElement).toBe(search)
  document.documentElement.scrollTop = 100
  fireEvent.change(search, { target: { value: "  fPs " } })
  expect(document.documentElement.scrollTop).toBe(0)
  expect(screen.queryByText("Log")).toBeNull()
  expect(screen.getByText("FPS").previousElementSibling?.textContent).toBe(
    "Graphics",
  )
  fireEvent.change(search, { target: { value: "Quality" } })
  expect(screen.getByText("No matching hidden launch options.")).toBeTruthy()
  expect(screen.queryByText("Quality")).toBeNull()
  expect(api.read_store_json).not.toHaveBeenCalled()
  clearSearch(search)
  expect(screen.getAllByText("Unhide")).toHaveLength(2)
  fireEvent.change(search, { target: { value: "Log" } })
  await selectGroup("Local")
  expect(editor().value).toBe("-current")
  await selectGroup("Hidden")
  expect(field().value).toBe("")
  fireEvent.change(field(), { target: { value: "Log" } })
  fireEvent.click(button("Back to apps"))
  fireEvent.click(
    await screen.findByLabelText("Edit launch options for Lighthouse"),
  )
  await waitForOptions("-current")
  await selectGroup("Hidden")
  expect(field().value).toBe("")
})

test.each(["Local", "Hidden"])(
  "%s search restores a hidden dropdown and filtered descendants through the full catalog",
  async (tab) => {
    const key = "dlo.desktop.steam.1234"
    const mode = { valueId: "mode", group: "Graphics" }
    localStorage.setItem(
      key,
      JSON.stringify({
        launchOptions: [
          launchOptionFactory({
            ...mode,
            id: "a",
            name: "Display",
            valueName: "Auto",
          }),
          launchOptionFactory({
            ...mode,
            id: "b",
            name: "Video",
            valueName: "Manual",
          }),
          launchOptionFactory({
            id: "bridge",
            name: "Video CPU",
            group: "Graphics",
          }),
          launchOptionFactory({
            id: "child",
            name: "Video CPU Log",
            group: "Graphics",
          }),
          launchOptionFactory({ id: "other", name: "Overlay", group: "Other" }),
        ],
        hiddenLaunchOptions: ["value:mode", "option:child", "option:other"],
      }),
    )
    start()
    await openEditor()
    await selectGroup(tab)
    const search = screen.getByLabelText(
      tab === "Local"
        ? "Search launch options and presets"
        : "Search launch options",
    )
    fireEvent.change(search, { target: { value: "  dISplay " } })
    expect(
      screen.getByText("Display").previousElementSibling?.textContent,
    ).toBe("Graphics")
    expect(screen.queryByText("Video CPU Log")).toBeNull()
    expect(screen.queryByRole("combobox")).toBeNull()
    expect(screen.getAllByText("Unhide")).toHaveLength(1)
    fireEvent.click(button("Unhide with children"))
    await waitFor(() =>
      expect(
        JSON.parse(localStorage.getItem(key)!).hiddenLaunchOptions,
      ).toEqual(["option:other"]),
    )
    if (tab === "Local") {
      expect(await screen.findByRole("combobox")).toBeTruthy()
      expect(screen.queryByRole("heading", { name: "Hidden" })).toBeNull()
    } else {
      expect(
        await screen.findByText("No matching hidden launch options."),
      ).toBeTruthy()
      clearSearch(search)
      expect(screen.getByText("Overlay")).toBeTruthy()
    }
  },
)

function expectSectionTitle(element: HTMLElement) {
  const style = getComputedStyle(element)
  expect(style.fontSize).toBe("var(--chakra-font-sizes-md)")
  expect(style.fontWeight).toBe("var(--chakra-font-weights-semibold)")
}

test.each(["Active", "Graphics"])(
  "keeps Local and Global headings consistent on %s before, during and after search",
  async (tab) => {
    localStorage.setItem(
      "dlo.desktop.steam.1234",
      JSON.stringify({
        launchOptions: [
          { id: "fps", name: "FPS limit", group: "Graphics", off: "-auto" },
          {
            id: "hud",
            name: "FPS overlay",
            group: "Graphics",
            enableGlobally: true,
            on: "-hud",
          },
        ],
      }),
    )
    start()
    await openEditor()
    await selectGroup(tab)
    const checkHeadings = () => {
      for (const name of ["Local", "Global"]) {
        expectSectionTitle(screen.getByRole("heading", { name }))
      }
    }
    checkHeadings()
    searchOptions("fps")
    checkHeadings()
    clearSearch(screen.getByLabelText("Search launch options and presets"))
    checkHeadings()
  },
)

test("combined search puts Hidden after game and global presets from every store", async () => {
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        launchOptionFactory({ name: "Quality limit" }),
        launchOptionFactory({ name: "Quality overlay", enableGlobally: true }),
        launchOptionFactory({ id: "mode", name: "Quality mode" }),
      ],
      hiddenLaunchOptions: ["option:mode"],
    }),
  )
  localStorage.setItem(
    recipeStoresStorageKey,
    JSON.stringify([
      {
        url: "https://example.com/store.json",
        store: {
          name: "Extra",
          description: "",
          type: "github",
          github: { repository: "example/extra", branch: "dev" },
        },
      },
    ]),
  )
  const api = start()
  api.read_store_json.mockImplementation(async ({ url }) => {
    const store = url.includes("example/extra") ? "extra" : "default"
    const scope = url.includes("%2A") ? "global" : "game"
    return {
      status: 200,
      body: url.includes("api.github.com")
        ? [{ type: "file", name: "render.json" }]
        : {
            id: "render",
            name: `Quality ${store} ${scope}`,
            author: "Sample",
            description: "",
            launchOptions: [{ recipeId: "renderer", launchOptionId: "mode" }],
          },
    }
  })
  await openEditor()
  searchOptions("quality")
  await waitFor(() =>
    expect(screen.getAllByLabelText(/^Use Quality /)).toHaveLength(4),
  )
  expect(
    screen.getAllByText(/^Quality /).map((item) => item.textContent),
  ).toEqual([
    "Quality overlay",
    "Quality limit",
    "Quality default game",
    "Quality default global",
    "Quality extra game",
    "Quality extra global",
    "Quality mode",
  ])
  expect(section("Hidden").getByText("Quality mode")).toBeTruthy()
  for (const name of ["Local", "Global", "Hidden"]) {
    expectSectionTitle(screen.getByRole("heading", { name }))
  }
  const checkStore = () => {
    expectSectionTitle(screen.getByText("Extra"))
    for (const label of screen.getAllByText(/^(Game|Global) presets$/)) {
      expect(getComputedStyle(label).fontSize).toBe(
        "var(--chakra-font-sizes-sm)",
      )
    }
  }
  checkStore()
  await selectGroup("Presets")
  checkStore()
  const search = screen.getByLabelText("Search presets")
  fireEvent.change(search, { target: { value: "extra" } })
  checkStore()
  clearSearch(search)
  checkStore()
})

test("hidden hits remain available while presets load and prevent a false empty search", async () => {
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        launchOptionFactory({
          id: "limit",
          name: "Quality limit",
          group: "Graphics",
          off: "-skip",
        }),
        launchOptionFactory({ id: "other", name: "Other", group: "Video" }),
      ],
      hiddenLaunchOptions: ["option:limit"],
    }),
  )
  const api = start()
  let resolve!: () => void
  const pending = new Promise<void>((done) => {
    resolve = done
  })
  api.read_store_json.mockImplementation(async () => {
    await pending
    return { status: 404 }
  })
  await openEditor()
  for (const tab of ["Active", "Global", "Video", "Local"]) {
    await selectGroup(tab)
    searchOptions("   ")
    expect(screen.queryByText("Unhide")).toBeNull()
    searchOptions("quality")
    expect(section("Hidden").getByText("Quality limit")).toBeTruthy()
    expect(screen.queryByLabelText("Quality limit")).toBeNull()
    expect(screen.getByLabelText("Loading presets")).toBeTruthy()
    expect(screen.queryByText(/No matching/)).toBeNull()
  }
  resolve()
  await waitFor(() =>
    expect(screen.queryByLabelText("Loading presets")).toBeNull(),
  )
  expect(screen.queryByText(/No matching/)).toBeNull()
  expect(button("Active1")).toBeTruthy()
  await selectGroup("Presets")
  fireEvent.change(screen.getByLabelText("Search presets"), {
    target: { value: "quality" },
  })
  expect(screen.queryByText("Unhide")).toBeNull()
  expect(screen.queryByText("Quality limit")).toBeNull()
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("combined search keeps hidden descendants separate and restores a single option in place", async () => {
  const key = "dlo.desktop.steam.1234"
  const launchOptions = ["Tools", "Tools CPU", "Tools CPU Temperature"].map(
    (name) => launchOptionFactory({ id: name, name, off: "-flag" }),
  )
  localStorage.setItem(key, JSON.stringify({ launchOptions }))
  start()
  await openEditor()
  fireEvent.click(button("Tools actions"))
  fireEvent.click(await screen.findByText("Hide with children"))
  await waitFor(() =>
    expect(
      JSON.parse(localStorage.getItem(key)!).hiddenLaunchOptions,
    ).toHaveLength(3),
  )
  searchOptions("Tools")
  expect(screen.queryAllByRole("listitem")).toHaveLength(0)
  expect(section("Hidden").getAllByText("Unhide")).toHaveLength(3)
  const rows = await screen.findAllByText("Unhide")
  expect(rows).toHaveLength(3)
  const subtreeButtons = screen.getAllByText("Unhide with children")
  expect(subtreeButtons).toHaveLength(2)
  expect(subtreeButtons.map((b) => b.nextElementSibling)).toEqual(
    rows.slice(0, 2),
  )
  expect(screen.queryByLabelText("Search launch options")).toBeNull()
  fireEvent.click(rows[0])
  await waitFor(() => expect(screen.getAllByText("Unhide")).toHaveLength(2))
  expect(section("Local").getByLabelText("Tools")).toBeTruthy()
  expect(section("Hidden").queryByText("Tools")).toBeNull()
  clearSearch(screen.getByLabelText("Search launch options and presets"))
  expect(screen.queryByRole("heading", { name: "Hidden" })).toBeNull()
  await selectGroup("Local")
  expect(await screen.findByText("Tools")).toBeTruthy()
  expect(screen.queryByText("CPU")).toBeNull()
  expect(screen.queryByText("Temperature")).toBeNull()
  await selectGroup("Hidden")
  fireEvent.click(button("Unhide with children"))
  expect(await screen.findByText("No hidden launch options.")).toBeTruthy()
  await waitFor(() =>
    expect(JSON.parse(localStorage.getItem(key)!).hiddenLaunchOptions).toEqual(
      [],
    ),
  )
  await selectGroup("Local")
  expect(await screen.findByText("Temperature")).toBeTruthy()
})

async function selectGroup(name: string) {
  const tab = screen.getByText(name).closest("button")!
  fireEvent.click(tab)
  await waitFor(() => expect(tab.getAttribute("aria-pressed")).toBe("true"))
  return tab
}
const searchOptions = (value: string) =>
  fireEvent.change(screen.getByLabelText("Search launch options and presets"), {
    target: { value },
  })
const scopeHeadings = () =>
  screen
    .queryAllByRole("heading", { name: /^(Global|Local)$/ })
    .map((heading) => heading.textContent)
const section = (name: string) =>
  within(screen.getByRole("heading", { name }).closest("section")!)

async function openGroupedEditor(snapshot = library, native = false) {
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        launchOptionFactory({ name: "FPS counter", group: "Graphics" }),
        launchOptionFactory({ name: "FPS limit", group: "local" }),
        launchOptionFactory({ name: "VSync", group: "local" }),
      ],
    }),
  )
  const commands = start(snapshot, native)
  await openEditor()
  return commands
}

async function editGroup(group: string) {
  fireEvent.click(await screen.findByLabelText("Group actions for " + group))
  fireEvent.click(await screen.findByText("Edit"))
  return screen.findByLabelText<HTMLInputElement>("Group")
}

function savedGroups() {
  const saved = JSON.parse(localStorage.getItem("dlo.desktop.steam.1234")!)
  return saved.launchOptions.map((option: { group: string }) => option.group)
}

async function expandAdvanced(form: ReturnType<typeof within>) {
  const trigger = form.getByRole("button", { name: "Advanced" })
  expect(trigger.getAttribute("aria-expanded")).toBe("false")
  expect(
    trigger.querySelector(".lucide-chevron-down[aria-hidden=true]"),
  ).toBeTruthy()
  fireEvent.click(trigger)
  await waitFor(() =>
    expect(trigger.getAttribute("aria-expanded")).toBe("true"),
  )
  expect(
    trigger.querySelector(".lucide-chevron-up[aria-hidden=true]"),
  ).toBeTruthy()
}

async function openDropdownEditor(fallbackValue = false) {
  const renderer = { name: "Renderer", valueId: "driver" }
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      // With no explicit state the core selects the first sibling even
      // without a fallback. An explicit opt-out leaves the picker unset.
      profiles: fallbackValue
        ? {}
        : {
            100: { originalLaunchOptions: "-current", state: { auto: false } },
          },
      launchOptions: [
        { ...renderer, id: "auto", valueName: "Automatic" },
        {
          ...renderer,
          id: "vk",
          valueName: "Vulkan",
          on: "-vulkan",
          fallbackValue,
        },
        { ...renderer, id: "gl", valueName: "OpenGL", on: "-opengl" },
      ],
    }),
  )
  start()
  await openEditor()
  const picker = screen.getByLabelText("Renderer")
  expect(picker.textContent).toBe(fallbackValue ? "Vulkan" : "None")
  fireEvent.click(button("Renderer actions"))
  fireEvent.click(await screen.findByText("Edit"))
  const parent = within(
    await screen.findByRole("dialog", { name: "Edit launch option" }),
  )
  const list = parent.getByRole("list", { name: "Dropdown values" })
  const values = () =>
    within(list)
      .getAllByRole("listitem")
      .map((row) => row.querySelector("p")!.textContent)
  const actions = async (label: string, action: string) => {
    fireEvent.click(parent.getByLabelText(label + " value actions"))
    const menu = within(await screen.findByRole("menu", { hidden: true }))
    fireEvent.click(menu.getByText(action))
    await waitFor(() =>
      expect(screen.queryByRole("menu", { hidden: true })).toBeNull(),
    )
  }
  return { picker, parent, values, actions }
}

test("removing a single dropdown value from its own editor names only that value", async () => {
  const { actions, values } = await openDropdownEditor(true)
  await actions("OpenGL", "Edit")
  const child = within(
    await screen.findByRole("dialog", { name: "Edit dropdown value" }),
  )
  fireEvent.click(child.getByRole("button", { name: "Remove launch option" }))
  await screen.findByText('Do you want to remove the "OpenGL" dropdown value?')
  fireEvent.click(button("Confirm"))
  await waitFor(() => expect(values()).toEqual(["Vulkan", "Automatic"]))
})

test("edits a non-selected dropdown value independently and returns to the common fields", async () => {
  const { picker, parent, values, actions } = await openDropdownEditor(true)
  expect(values()).toEqual(["OpenGL", "Vulkan", "Automatic"])
  expect(parent.queryByLabelText("On command")).toBeNull()
  expect(parent.getByText("None")).toBeTruthy()
  expect(parent.getByText("Default").closest("li")?.textContent).toContain(
    "Vulkan",
  )
  await actions("OpenGL", "Edit")
  const child = within(
    await screen.findByRole("dialog", { name: "Edit dropdown value" }),
  )
  const command = child.getByLabelText<HTMLInputElement>("On command")
  expect(child.queryByText("Done")).toBeNull()
  expect(child.getByRole("button", { name: "Close" })).toBeTruthy()
  expect(command.value).toBe("-opengl")
  fireEvent.change(command, { target: { value: "-gl" } })
  await expandAdvanced(child)
  const value = child.getByLabelText<HTMLInputElement>("Value Name")
  expect(value.value).toBe("OpenGL")
  fireEvent.change(value, { target: { value: "Legacy" } })
  await waitFor(() => expect(value.value).toBe("Legacy"))
  fireEvent.keyDown(value, { key: "Escape" })
  await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1))
  expect(parent.getByText("-gl")).toBeTruthy()
  expect(values()).toEqual(["Legacy", "Vulkan", "Automatic"])
  expect(picker.textContent).toBe("Vulkan")
  fireEvent.change(parent.getByLabelText("Name"), {
    target: { value: "Backend" },
  })
  await waitFor(() =>
    expect(parent.getByLabelText<HTMLInputElement>("Name").value).toBe(
      "Backend",
    ),
  )
  fireEvent.click(parent.getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(screen.getByLabelText("Backend").textContent).toBe("Vulkan")
  const settings = JSON.parse(localStorage.getItem("dlo.desktop.steam.1234")!)
  expect(settings.launchOptions).toMatchObject([
    { id: "auto", name: "Backend", valueName: "Automatic", on: "" },
    {
      id: "vk",
      name: "Backend",
      valueName: "Vulkan",
      on: "-vulkan",
      fallbackValue: true,
    },
    {
      id: "gl",
      name: "Backend",
      valueName: "Legacy",
      on: "-gl",
      fallbackValue: false,
    },
  ])
})

test("manages unset dropdown values with bounded moves, fallback, duplication and confirmed removal", async () => {
  const { parent, values, actions } = await openDropdownEditor()
  const up = parent.getByLabelText<HTMLButtonElement>("Move Vulkan up")
  const down = parent.getByLabelText<HTMLButtonElement>("Move Vulkan down")
  expect(up.nextElementSibling).toBe(down)
  expect(getComputedStyle(up.parentElement!).gap).toBe(
    "var(--chakra-spacing-2)",
  )
  expect(
    parent.getByLabelText<HTMLButtonElement>("Move OpenGL up").disabled,
  ).toBe(true)
  expect(
    parent.getByLabelText<HTMLButtonElement>("Move Automatic down").disabled,
  ).toBe(true)
  fireEvent.click(down)
  await waitFor(() =>
    expect(values()).toEqual(["OpenGL", "Automatic", "Vulkan"]),
  )
  expect(down.disabled).toBe(true)
  expect(document.activeElement).toBe(up)
  const fallback = (name: string) =>
    parent.getByLabelText<HTMLInputElement>(`Set ${name} as fallback value`)
  expect(parent.queryByText("Default")).toBeNull()
  fireEvent.click(fallback("Vulkan"))
  await waitFor(() => expect(fallback("Vulkan").checked).toBe(true))
  fireEvent.click(fallback("OpenGL"))
  await waitFor(() => expect(fallback("Vulkan").checked).toBe(false))
  expect(fallback("OpenGL").checked).toBe(true)
  await actions("OpenGL", "Duplicate")
  await waitFor(() =>
    expect(values()).toEqual([
      "OpenGL",
      "Automatic",
      "Vulkan",
      "OpenGL (Copy)",
    ]),
  )
  expect(fallback("OpenGL (Copy)").checked).toBe(false)
  await actions("OpenGL (Copy)", "Remove")
  expect(
    await screen.findByText(/"OpenGL \(Copy\)" dropdown value/),
  ).toBeTruthy()
  fireEvent.click(button("Cancel"))
  await waitFor(() => expect(screen.queryByText("Cancel")).toBeNull())
  expect(values()).toHaveLength(4)
  await actions("OpenGL (Copy)", "Remove")
  fireEvent.click(await screen.findByText("Confirm"))
  await expectSuccessToast(
    "Launch option removed",
    "OpenGL (Copy) has been removed.",
  )
  await waitFor(() =>
    expect(values()).toEqual(["OpenGL", "Automatic", "Vulkan"]),
  )
  fireEvent.click(parent.getByText("Remove launch options"))
  expect(
    await screen.findByText("Do you want to remove 3 launch options?"),
  ).toBeTruthy()
  fireEvent.click(button("Cancel"))
  await waitFor(() => expect(screen.queryByText("Cancel")).toBeNull())
  expect(values()).toHaveLength(3)
  fireEvent.click(parent.getByText("Remove launch options"))
  fireEvent.click(await screen.findByText("Confirm"))
  await expectSuccessToast(
    "Launch options removed",
    "3 launch options have been removed.",
  )
})

test("Quick select lists all IDs, resets its prompt and clears Add and Edit via None", async () => {
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        launchOptionFactory({
          name: "Video",
          valueId: "Video-ID",
          valueName: "High",
        }),
        launchOptionFactory({ name: "Audio", valueId: "audio" }),
      ],
    }),
  )
  start()
  await openEditor()
  fireEvent.click(button("Add launch option"))
  const add = within(await screen.findByRole("dialog"))
  fireEvent.change(add.getByLabelText("Name"), { target: { value: "Extra" } })
  await expandAdvanced(add)
  const id = add.getByLabelText<HTMLInputElement>("Value ID")
  const fallback = add.getByLabelText<HTMLInputElement>("Set as fallback value")
  expect(fallback.disabled).toBe(true)
  expect(
    add.getByText("Enter a Value ID to set a dropdown fallback."),
  ).toBeTruthy()
  fireEvent.change(id, { target: { value: "vid" } })
  const trigger = add.getByLabelText("Value ID Quick select")
  fireEvent.click(trigger)
  const list = within(await openListbox())
  expect(
    list.getAllByRole("option", { hidden: true }).map((o) => o.textContent),
  ).toEqual(["None", "audio", "Video-ID"])
  fireEvent.click(list.getByText("Video-ID"))
  await waitFor(() => expect(id.value).toBe("Video-ID"))
  expect(trigger.textContent).toBe("Quick select")
  expect(fallback.disabled).toBe(false)
  await choose(trigger, "None")
  await waitFor(() => expect(id.value).toBe(""))
  expect(fallback.disabled).toBe(true)
  fireEvent.change(id, { target: { value: "Raw.ID-42" } })
  fireEvent.blur(id)
  fireEvent.click(add.getByText("Add launch option", { selector: "button" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  fireEvent.click(button("Extra actions"))
  fireEvent.click(await screen.findByText("Edit"))
  const edit = within(await screen.findByRole("dialog"))
  await expandAdvanced(edit)
  const saved = edit.getByLabelText<HTMLInputElement>("Value ID")
  expect(saved.value).toBe("Raw.ID-42")
  await choose(edit.getByLabelText("Value ID Quick select"), "audio")
  await waitFor(() => expect(saved.value).toBe("audio"))
  await choose(edit.getByLabelText("Value ID Quick select"), "None")
  await waitFor(() => expect(saved.value).toBe(""))
})

test("chooses a group separately from free text and preserves signed priority across edits", async () => {
  await openGroupedEditor()
  fireEvent.click(button("Add launch option"))
  const form = within(await screen.findByRole("dialog"))
  fireEvent.change(form.getByLabelText("Name"), { target: { value: "Extra" } })
  fireEvent.click(form.getByText("Advanced"))
  const group = await form.findByLabelText<HTMLInputElement>("Group")
  fireEvent.change(group, { target: { value: "unrelated" } })
  await choose(form.getByLabelText("Group Quick select"), "Graphics")
  await waitFor(() => expect(group.value).toBe("Graphics"))

  const priority = form.getByRole<HTMLInputElement>("spinbutton", {
    name: "Priority",
  })
  expect(priority.value).toBe("")
  expect(priority.step).toBe("any")
  expect(priority.min).toBe("")
  expect(priority.max).toBe("")
  const decrease = form.getByLabelText<HTMLButtonElement>("Decrease priority")
  const increase = form.getByLabelText<HTMLButtonElement>("Increase priority")
  expect(decrease.type).toBe("button")
  expect(increase.type).toBe("button")
  fireEvent.click(decrease)
  await waitFor(() => expect(priority.value).toBe("-1"))
  fireEvent.input(priority, { target: { value: "-0.9" } })
  await waitFor(() => expect(priority.value).toBe("-0.9"))
  fireEvent.click(increase)
  await waitFor(() => expect(priority.value).toBe("0.1"))
  fireEvent.keyDown(priority, { key: "ArrowDown" })
  await waitFor(() => expect(priority.value).toBe("-0.9"))
  fireEvent.keyDown(priority, { key: "ArrowUp" })
  await waitFor(() => expect(priority.value).toBe("0.1"))
  const submit = form.getByRole<HTMLButtonElement>("button", {
    name: "Add launch option",
  })
  // jsdom sanitizes incomplete numbers without modelling the badInput flag.
  const bad = vi
    .spyOn(priority.validity, "badInput", "get")
    .mockReturnValue(true)
  fireEvent.input(priority)
  const priorityError = form.getByRole("alert")
  expect(priority.parentElement!.nextElementSibling).toBe(priorityError)
  expect(priority.getAttribute("aria-describedby")).toBe(priorityError.id)
  expect(priority.getAttribute("aria-invalid")).toBe("true")
  expect(submit.disabled).toBe(true)
  expect(decrease.disabled).toBe(true)
  expect(increase.disabled).toBe(true)
  bad.mockRestore()
  fireEvent.input(priority, { target: { value: "-2.5" } })
  await waitFor(() => expect(submit.disabled).toBe(false))
  expect(form.queryByRole("alert")).toBeNull()
  expect(priority.hasAttribute("aria-describedby")).toBe(false)
  fireEvent.click(submit)
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  await selectGroup("Graphics")
  fireEvent.click(button("Extra actions"))
  fireEvent.click(await screen.findByText("Edit"))
  const edit = within(await screen.findByRole("dialog"))
  fireEvent.click(edit.getByText("Advanced"))
  const saved = await edit.findByRole<HTMLInputElement>("spinbutton", {
    name: "Priority",
  })
  expect(saved.value).toBe("-2.5")
  fireEvent.click(edit.getByLabelText("Increase priority"))
  await waitFor(() => expect(saved.value).toBe("-1.5"))
  fireEvent.click(edit.getByLabelText("Decrease priority"))
  await waitFor(() => expect(saved.value).toBe("-2.5"))
  const input = edit.getByLabelText<HTMLInputElement>("Group")
  expect(input.value).toBe("Graphics")
  await choose(edit.getByLabelText("Group Quick select"), "None")
  await waitFor(() => expect(input.value).toBe(""))
  fireEvent.input(saved, { target: { value: "7" } })
  const stored = () =>
    JSON.parse(
      localStorage.getItem("dlo.desktop.steam.1234")!,
    ).launchOptions.find((item: { name: string }) => item.name === "Extra")
  await waitFor(() =>
    expect(stored()).toMatchObject({ group: "", priority: 7 }),
  )
  fireEvent.input(saved, { target: { value: "" } })
  await waitFor(() => expect(stored().priority).toBe(0))
})

test("places group actions beside named tabs and edits the clicked group during search", async () => {
  await openGroupedEditor()
  for (const name of ["Active", "Local", "Global", "Hidden"]) {
    const tab = screen.getByText(name).closest("button")!
    const spacer = tab.nextElementSibling as HTMLElement
    expect(spacer.getAttribute("aria-hidden")).toBe("true")
    expect(spacer.tabIndex).toBe(-1)
    expect(spacer.childNodes).toHaveLength(0)
  }
  const selected = await selectGroup("Graphics")
  const toolbar = within(button("Add launch option").parentElement!)
  expect(toolbar.getAllByRole("button")).toHaveLength(1)
  expect(
    screen.getAllByRole("button", { name: /^Group actions for / }),
  ).toHaveLength(2)
  const target = screen.getByText("local").closest("button")!
  const actions = button("Group actions for local")
  expect(target.parentElement).toBe(actions.parentElement)
  searchOptions("FPS")
  const groups = screen.getByLabelText<HTMLInputElement>("Search groups")
  fireEvent.change(groups, { target: { value: "a" } })
  fireEvent.click(actions)
  fireEvent.click(await screen.findByText("Edit"))
  const input = await screen.findByLabelText<HTMLInputElement>("Group")
  expect(input.value).toBe("local")
  expect(groups.value).toBe("a")
  expect(selected.getAttribute("aria-pressed")).toBe("true")
  expect(target.getAttribute("aria-pressed")).toBe("false")
  expect(
    screen.getByLabelText<HTMLInputElement>("Search launch options and presets")
      .value,
  ).toBe("FPS")
  expect(
    screen.getByText(
      "Move all launch options in this group together. Use an existing group to merge them, or leave empty to ungroup them.",
    ),
  ).toBeTruthy()
  fireEvent.change(input, { target: { value: "Display" } })
  fireEvent.keyDown(input, { key: "Enter" })
  expect(screen.queryByText("Cancel")).toBeNull()
  fireEvent.click(button("Save"))
  await screen.findByText('Move all launch options from "local" to "Display"?')
  expect(savedGroups()).toEqual(["Graphics", "local", "local"])
  fireEvent.click(button("Save"))
  await screen.findByLabelText("Group actions for Display")
  expect(savedGroups()).toEqual(["Graphics", "Display", "Display"])
  expect(screen.queryByLabelText("Group actions for local")).toBeNull()
  expect(screen.getByLabelText("Group actions for Graphics")).toBeTruthy()
  expect(screen.getByText("VSync")).toBeTruthy()
})

test("group rename retains a failed draft, retries Save and dismisses changes without writing", async () => {
  await openGroupedEditor()
  const input = await editGroup("Graphics")
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementationOnce(() => {
      throw new Error("storage full")
    })
  fireEvent.change(input, { target: { value: "Video" } })
  fireEvent.click(button("Save"))
  expect(write).not.toHaveBeenCalled()
  fireEvent.click(button("Save"))
  const draft = await screen.findByLabelText<HTMLInputElement>("Group")
  const error = within(screen.getByRole("dialog")).getByRole("alert")
  expect(error.textContent).toContain("storage full")
  expect(draft.parentElement!.nextElementSibling).toBe(error)
  expect(draft.getAttribute("aria-describedby")).toBe(error.id)
  expect(draft.value).toBe("Video")
  expect(savedGroups()).toEqual(["Graphics", "local", "local"])
  fireEvent.click(button("Save"))
  fireEvent.click(button("Save"))
  await screen.findByLabelText("Group actions for Video")
  expect(savedGroups()).toEqual(["Video", "local", "local"])
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /Video/, pressed: true }),
    ),
  )
  for (const action of ["Escape", "Close"]) {
    const reopened = await editGroup("Video")
    expect(reopened.value).toBe("Video")
    write.mockClear()
    fireEvent.change(reopened, { target: { value: "Other" } })
    if (action === "Close") fireEvent.click(button("Close"))
    else fireEvent.keyDown(reopened, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(write).not.toHaveBeenCalled()
  }
}, 15000)

test("group Quick select reviews merge and ungroup with Save, Cancel preserves the draft", async () => {
  await openGroupedEditor()
  await editGroup("local")
  await choose(screen.getByLabelText("Group Quick select"), "Graphics")
  fireEvent.click(button("Save"))
  await screen.findByText('Move all launch options from "local" to "Graphics"?')
  fireEvent.click(button("Cancel"))
  const draft = await screen.findByLabelText<HTMLInputElement>("Group")
  expect(draft.value).toBe("Graphics")
  expect(savedGroups()).toEqual(["Graphics", "local", "local"])
  fireEvent.click(button("Save"))
  fireEvent.click(button("Save"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(savedGroups()).toEqual(["Graphics", "Graphics", "Graphics"])
  await editGroup("Graphics")
  await choose(screen.getByLabelText("Group Quick select"), "None")
  fireEvent.click(button("Save"))
  await screen.findByText('Ungroup all launch options in "Graphics"?')
  expect(savedGroups()).toEqual(["Graphics", "Graphics", "Graphics"])
  fireEvent.click(button("Save"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(savedGroups()).toEqual(["", "", ""])
}, 15000)

test.each([false, true])(
  "native close discards unconfirmed group edits, confirmation open: %s",
  async (confirming) => {
    const commands = await openGroupedEditor(library, true)
    const input = await editGroup("local")
    fireEvent.change(input, { target: { value: "Display" } })
    if (confirming) fireEvent.click(button("Save"))
    await requestClose()
    await waitFor(() =>
      expect(commands.finish_window_close).toHaveBeenCalledTimes(1),
    )
    expect(savedGroups()).toEqual(["Graphics", "local", "local"])
  },
)

test("confirms deletion of the filtered sidebar group without selecting it", async () => {
  await openGroupedEditor()
  await selectGroup("Graphics")
  fireEvent.change(screen.getByLabelText("Search groups"), {
    target: { value: "loc" },
  })
  fireEvent.click(button("Group actions for local"))
  fireEvent.click(await screen.findByText("Delete"))
  await screen.findByText('Delete all 2 launch options in "local"?')
  fireEvent.click(button("Cancel"))
  fireEvent.click(
    await screen.findByRole("button", { name: "Group actions for local" }),
  )
  fireEvent.click(await screen.findByText("Delete"))
  const confirmation = within(await screen.findByRole("dialog"))
  fireEvent.click(confirmation.getByRole("button", { name: "Delete" }))
  await waitFor(() =>
    expect(screen.queryByLabelText("Group actions for local")).toBeNull(),
  )
  expect(screen.getByText("FPS counter")).toBeTruthy()
  fireEvent.change(screen.getByLabelText("Search groups"), {
    target: { value: "" },
  })
  expect(
    screen
      .getByText("Graphics")
      .closest("button")
      ?.getAttribute("aria-pressed"),
  ).toBe("true")
})

test("keeps group selection available but disables group actions in read-only mode", async () => {
  await openGroupedEditor({ ...library, canWrite: false })
  await selectGroup("Graphics")
  expect(button("Group actions for Graphics").disabled).toBe(true)
  expect(button("Group actions for local").disabled).toBe(true)
})

test("searches all groups from each tab and restores its rows when cleared", async () => {
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        launchOptionFactory({ name: "FPS counter" }),
        launchOptionFactory({ name: "FPS overlay", enableGlobally: true }),
        launchOptionFactory({ name: "Display", group: "Graphics" }),
        launchOptionFactory({ name: "Display FPS", group: "Graphics" }),
        launchOptionFactory({
          name: "FPS limit",
          group: "Performance",
          enableGlobally: true,
        }),
      ],
    }),
  )
  const api = start()
  await openEditor()
  for (const tab of ["Local", "Global", "Graphics"]) {
    const selected = await selectGroup(tab)
    const rows = () =>
      screen.getAllByRole("listitem").map((row) => row.textContent)
    const initial = rows()
    searchOptions("  fPs ")
    expect(scopeHeadings()).toEqual(["Global", "Local"])
    expect(section("Global").getAllByRole("checkbox")).toHaveLength(2)
    expect(section("Global").getByLabelText("FPS overlay")).toBeTruthy()
    expect(section("Global").getByLabelText("FPS limit")).toBeTruthy()
    expect(section("Local").getAllByRole("checkbox")).toHaveLength(2)
    expect(section("Local").getByLabelText("FPS counter")).toBeTruthy()
    const child = section("Local").getByLabelText("Display FPS").closest("li")!
    expect(child.textContent).toContain("Graphics")
    expect(child.parentElement?.closest("li")).toBeNull()
    expect(screen.queryByLabelText("Original launch options")).toBeNull()
    searchOptions("")
    expect(selected.getAttribute("aria-pressed")).toBe("true")
    expect(rows()).toEqual(initial)
    searchOptions("   ")
    expect(rows()).toEqual(initial)
  }
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("shows the original field only in Local and skips empty search sections", async () => {
  localStorage.setItem(
    "dlo.desktop.preferences",
    JSON.stringify({ launchOptionSort: "local-alphabetical" }),
  )
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        launchOptionFactory({
          name: "Launch overlay",
          group: "Tools",
          enableGlobally: true,
        }),
      ],
    }),
  )
  start()
  await openEditor()
  await selectGroup("Global")
  searchOptions("launch")
  expect(scopeHeadings()).toEqual(["Local", "Global"])
  expect(section("Local").getByLabelText("Original launch options")).toBe(
    editor(),
  )
  expect(editor().value).toBe("-current")
  searchOptions("Original")
  expect(scopeHeadings()).toEqual(["Local"])
  searchOptions("overlay")
  expect(scopeHeadings()).toEqual(["Global"])
  expect(screen.queryByLabelText("Original launch options")).toBeNull()
  searchOptions("-current")
  expect(scopeHeadings()).toEqual([])
  searchOptions("")
  expect(scopeHeadings()).toEqual([])
  expect(screen.queryByLabelText("Original launch options")).toBeNull()
})

test("keeps same-name dropdowns in their own groups with shared global state", async () => {
  localStorage.setItem(
    "dlo.desktop.preferences",
    JSON.stringify({ showCommands: true }),
  )
  const option = { name: "Quality", valueId: "quality", group: "local" }
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        launchOptionFactory({
          ...option,
          id: "low",
          on: "-low",
          enableGlobally: true,
        }),
        launchOptionFactory({ ...option, id: "medium", on: "-medium" }),
        launchOptionFactory({
          ...option,
          group: "group:local",
          id: "high",
          on: "-high",
        }),
      ],
    }),
  )
  start()
  await openEditor()
  fireEvent.change(screen.getByLabelText("Search groups"), {
    target: { value: "group:" },
  })
  searchOptions("quality")
  expect(scopeHeadings()).toEqual(["Global"])
  const global = section("Global")
  const picker = (group: string) =>
    within(global.getByText(group).closest("li")!).getByRole<HTMLButtonElement>(
      "combobox",
    )
  expect(global.getAllByRole("combobox")).toHaveLength(2)
  expect(picker("local").textContent).toBe("-low")
  expect(picker("group:local").textContent).toBe("None")
  expect(picker("local").closest("[data-checked]")).toBeTruthy()
  expect(picker("group:local").closest("[data-checked]")).toBeNull()
  expect(global.getByText("ON: -low")).toBeTruthy()
  await choose(picker("group:local"), "-high")
  await waitFor(() => expect(picker("group:local").textContent).toBe("-high"))
  expect(picker("local").textContent).toBe("None")
  expect(picker("local").closest("[data-checked]")).toBeNull()
  expect(picker("group:local").closest("[data-checked]")).toBeTruthy()
  expect(global.getByText("ON: -high")).toBeTruthy()
  expect(global.queryByText("ON: -low")).toBeNull()
})

const sampleRecipe = {
  id: "renderer",
  name: "Renderer pack",
  launchOptions: [
    {
      id: "renderer",
      name: "Renderer",
      valueId: "render",
      valueName: "Low",
      on: "-low",
      fallbackValue: true,
      source: { storeKey: "untrusted" },
      requireExplicitSelection: true,
    },
    { id: "show", name: "Overlay", on: "-on", off: "-off" },
  ],
  environmentVariableMerges: [
    { id: "extra", name: "TEST_CONFIG", delimiter: ":" },
  ],
}

test("a late missing-recipe failure clears the pending notice and allows retry", async () => {
  const notify = vi.fn()
  const catalog = await openCatalog(1234, true, {
    synced: vi.fn(),
    updateRunner: vi.fn(),
    notify,
  })
  const save = vi.fn().mockRejectedValue(new Error("Timed out"))
  let finish!: () => void
  vi.spyOn(catalog.settings, "lateCommit").mockReturnValue(
    new Promise((resolve) => {
      finish = () => resolve(undefined)
    }),
  )
  function Review() {
    const review = useReview(catalog.settings, notify)
    return (
      <>
        <button
          onClick={() =>
            void review.open(
              {
                name: "Test",
                launchOptions: [launchOptionFactory({ name: "Test" })],
              },
              { save, signal: new AbortController().signal },
            )
          }
        >
          Review
        </button>
        {review.dialog}
      </>
    )
  }
  try {
    render(
      <ChakraProvider value={desktopSystem}>
        <Review />
      </ChakraProvider>,
    )
    fireEvent.click(button("Review"))
    const submit = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Add to Launch Options",
    })
    fireEvent.click(submit)
    await screen.findByText(/Recipe save still pending/)
    expect(submit.disabled).toBe(true)
    await act(async () => finish())
    await screen.findByText(/The recipe was not saved/)
    expect(screen.queryByText(/Recipe save still pending/)).toBeNull()
    expect(submit.disabled).toBe(false)
    expect(notify).not.toHaveBeenCalled()
  } finally {
    catalog.dispose()
  }
})

test("recipe store can search and refetch public recipes after the initial library read fails", async () => {
  const api = start({ ...library, usesRunner: true })
  api.read_runner.mockRejectedValue("Settings unavailable.")
  api.read_store_json
    .mockResolvedValueOnce({ status: 503 })
    .mockResolvedValue({ status: 200, body: [sampleRecipe] })
  await screen.findByText(/Could not refresh the library.*Settings unavailable/)
  expect(getComputedStyle(button("Try again")).marginInlineStart).toBe("auto")
  fireEvent.click(button("Recipe store"))
  const failure = await screen.findByText(
    "Could not download recipes (HTTP 503).",
  )
  expect(failure.getAttribute("role")).toBe("alert")
  expect(getComputedStyle(failure).textAlign).toBe("center")
  fireEvent.click(button("Refetch recipes"))
  await screen.findByText("Renderer pack")
  expect(button("Renderer pack").disabled).toBe(true)
  fireEvent.change(screen.getByLabelText("Search recipes"), {
    target: { value: "no matches" },
  })
  expect(
    getComputedStyle(await screen.findByText("No matching recipes.")).textAlign,
  ).toBe("center")
  clearSearch(screen.getByLabelText("Search recipes"))
  expect(await screen.findByText("Renderer pack")).toBeTruthy()
  expect(api.read_store_json).toHaveBeenCalledTimes(2)
  expect(api.read_runner).toHaveBeenCalledTimes(1)
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
  expect(api.save_runner_catalog).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("recipe browsing survives a settings error and imports remain guarded until reload", async () => {
  const api = start({ ...library, games: [], usesRunner: true })
  api.read_runner.mockResolvedValue({
    home: "/fixture",
    ready: true,
    settings: null,
  })
  api.read_store_json.mockResolvedValue({ status: 200, body: [sampleRecipe] })
  await screen.findByText("No installed apps found")
  api.read_runner.mockRejectedValueOnce("Settings changed.")
  fireEvent.click(button("Recipe store"))
  await screen.findByText(/Settings changed/)
  expectBannerAction("Reload")
  await screen.findByText("Renderer pack")
  expect(button("Renderer pack").disabled).toBe(true)
  fireEvent.click(button("Reload"))
  await waitFor(() => expect(button("Renderer pack").disabled).toBe(false))
  expect(api.save_runner_catalog).not.toHaveBeenCalled()
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
})

async function expectSuccessToast(title: string, body: string) {
  const message = await screen.findByText(title)
  const toast = message.closest('[role="status"][data-live-announcer]')
  expect(toast).toBeTruthy()
  expect(message.closest('[aria-hidden="true"]')).toBeNull()
  expect(screen.getAllByText((text) => text.startsWith(title))).toHaveLength(1)
  expect(toast?.contains(screen.getByText(body))).toBe(true)
}

async function recipeReview() {
  const review = within(
    await screen.findByRole("dialog", { name: "Launch Options" }),
  )
  for (const section of ["Launch options", "Environment variable merges"]) {
    expect(getComputedStyle(review.getByText(section)).fontSize).toBe(
      "var(--chakra-font-sizes-md)",
    )
  }
  for (const name of [
    "Launch options to add",
    "Environment variable merges to add",
  ]) {
    const list = review.getByRole("list", { name })
    const entryGap = getComputedStyle(list).gap
    expect(entryGap).toBe("var(--chakra-spacing-4)")
    expect(getComputedStyle(list.parentElement!).gap).toBe(entryGap)
    expect(getComputedStyle(list.parentElement!.parentElement!).gap).toBe(
      "var(--chakra-spacing-6)",
    )
  }
  for (const label of review.getAllByText(
    /^(On command|Off command|Delimiter)$/,
  )) {
    expect(getComputedStyle(label.parentElement!).gap).toBe(
      "var(--chakra-spacing-1)",
    )
    expect(label.nextElementSibling?.tagName).toBe("PRE")
    expect(getComputedStyle(label.closest("li")!).gap).toBe(
      "var(--chakra-spacing-2)",
    )
  }
  const off = review.getByText("Off command").parentElement!
  expect(off.previousElementSibling?.textContent).toContain("On command")
  expect(getComputedStyle(off.parentElement!).gap).toBe(
    "var(--chakra-spacing-4)",
  )
  return review
}

test("recipe store review spaces global, empty and populated entries consistently", async () => {
  const api = start()
  api.read_store_json.mockResolvedValue({
    status: 200,
    body: [
      {
        ...sampleRecipe,
        launchOptions: [
          {
            name: "OptiScaler FrameGen",
            enableGlobally: true,
            on: "-on",
            off: "-off",
          },
          { name: "OptiScaler FrameGen (Off)" },
        ],
      },
    ],
  })
  await screen.findByText("Skylight")
  fireEvent.click(button("Recipe store"))
  fireEvent.click(await screen.findByText("Renderer pack"))
  const review = await recipeReview()
  const legend = review.getByText("Enabled globally")
  const heading = review.getByText("Launch options")
  expect(heading.nextElementSibling).toBe(legend)
  const row = getComputedStyle(heading.parentElement!)
  expect(row.flexDirection).toBe("row")
  expect(row.flexWrap).toBe("wrap")
  expect(row.alignItems).toBe("center")
  expect(getComputedStyle(legend).marginInlineStart).toBe("auto")
  const options = review.getByRole("list", { name: "Launch options to add" })
  expect(options.previousElementSibling?.contains(legend)).toBe(true)
  const empty = review.getByText("(Empty)").closest("li")!
  const populated = review.getByText("On command").closest("li")!
  expect(getComputedStyle(empty).gap).toBe(getComputedStyle(populated).gap)
  fireEvent.click(review.getByText("Cancel"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(screen.queryByText("Recipe imported")).toBeNull()
  expect(localStorage.getItem("dlo.desktop.steam.1234")).toBeNull()
})

test("recipe store reviews a sorted catalog, confirms skipping, retries failures and persists both lists without a game", async () => {
  let settings = JSON.stringify({
    profiles: {
      "201": { state: { show: true }, originalLaunchOptions: "-keep" },
    },
    launchOptions: [],
    environmentVariableMerges: [],
  })
  const api = start({ ...library, usesRunner: true })
  api.read_runner.mockImplementation(async () => ({
    home: "/fixture",
    ready: true,
    settings,
  }))
  api.read_store_json.mockResolvedValueOnce({ status: 403 }).mockResolvedValue({
    status: 200,
    body: [
      sampleRecipe,
      { name: "Invalid" },
      { name: "Alpha", launchOptions: [{ name: "Other" }] },
    ],
  })
  api.save_runner_catalog
    .mockRejectedValueOnce(new Error("Fixture full"))
    .mockImplementation(async ({ change }) => {
      expect(change.expectedSettings).toBe(settings)
      settings = change.settings
    })
  await screen.findByText("Skylight")
  fireEvent.click(button("Recipe store"))
  await screen.findByText(/GitHub rate limit/)
  fireEvent.click(button("Refetch recipes"))
  await screen.findByText("Renderer pack")
  expect(
    button("Alpha").compareDocumentPosition(button("Renderer pack")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  const recipes = screen.getByLabelText("Search recipes")
  fireEvent.change(recipes, { target: { value: "NDER" } })
  expect(screen.queryByText("Alpha")).toBeNull()
  clearSearch(recipes)
  expect(button("Alpha")).toBeTruthy()
  fireEvent.click(button("Renderer pack"))
  const review = await recipeReview()
  await screen.findByText("-off")
  expect(screen.getByText('":"')).toBeTruthy()
  fireEvent.click(button("Add all without review"))
  await screen.findByText("Add entire recipe?")
  expect(api.save_runner_catalog).not.toHaveBeenCalled()
  fireEvent.click(button("Add all"))
  await screen.findByText("Fixture full")
  expect(screen.queryByText("Recipe imported")).toBeNull()
  expect(JSON.parse(settings).launchOptions).toEqual([])
  fireEvent.click(review.getByRole("button", { name: "Add to Launch Options" }))
  await expectSuccessToast(
    "Recipe imported",
    "Renderer pack recipe has been imported.",
  )
  expect(screen.queryByText(/Fixture full/)).toBeNull()
  const saved = JSON.parse(settings)
  expect(saved.launchOptions).toHaveLength(2)
  expect(
    saved.launchOptions.find((v: { id: string }) => v.id === "renderer"),
  ).toMatchObject({
    source: {
      recipeId: "renderer",
      launchOptionId: "renderer",
      storeKey: expect.stringContaining("Wurielle"),
    },
    fallbackValue: true,
  })
  expect(
    saved.launchOptions.some(
      (v: { requireExplicitSelection: boolean }) => v.requireExplicitSelection,
    ),
  ).toBe(false)
  expect(saved.profiles["201"]).toMatchObject({
    state: { show: true },
    originalLaunchOptions: "-keep",
  })
  expect(saved.environmentVariableMerges).toEqual(
    sampleRecipe.environmentVariableMerges,
  )
  fireEvent.click(button("Stores"))
  fireEvent.click(button("Actions for Decky Launch Options Recipes"))
  fireEvent.click(await screen.findByText("Delete"))
  fireEvent.click(button("All apps"))
  await screen.findByText("Skylight")
  fireEvent.click(button("Recipe store"))
  await screen.findByText("Add recipe store")
  expect(screen.queryByText("Decky Launch Options Recipes")).toBeNull()
  expect(api.save_runner_catalog).toHaveBeenCalledTimes(2)
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
}, 25000)

test("Presets precedes Advanced and centers standalone states at the details section gap", async () => {
  const api = start()
  api.read_store_json.mockResolvedValue({ status: 404 })
  api.open_app_folder.mockRejectedValueOnce("Folder missing.")
  await openEditor()
  const presets = button("Presets")
  expect(presets.nextElementSibling).toBe(button("Advanced"))
  expect(getComputedStyle(presets.parentElement!).gap).toBe(
    "var(--chakra-spacing-2)",
  )

  await selectGroup("Advanced")
  fireEvent.click(button("Open app folder"))
  const error = await screen.findByRole("alert")
  const sectionGap = getComputedStyle(error.parentElement!).gap
  expect(sectionGap).toBe("var(--chakra-spacing-6)")
  expectBannerAction("Dismiss")
  fireEvent.click(button("Dismiss"))
  await selectGroup("Presets")
  const empty = await screen.findByText("No presets found for this app.")
  expect(
    empty.previousElementSibling?.contains(button("Refresh presets")),
  ).toBe(true)
  expect(getComputedStyle(empty.parentElement!).gap).toBe(sectionGap)
  expect(getComputedStyle(empty).textAlign).toBe("center")
  expect(getComputedStyle(empty).overflowWrap).toBe("anywhere")
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

async function resetSelectionPrompt() {
  const prompt = within(
    await screen.findByRole("dialog", {
      name: "Reset launch options selection",
    }),
  )
  expect(
    prompt.getByText(
      "Do you want to reset the launch options selection for this app?",
    ),
  ).toBeTruthy()
  await waitFor(() =>
    expect(document.activeElement).toBe(prompt.getByText("Cancel")),
  )
  return prompt
}

function mockQualityPreset(api: ReturnType<typeof start>, ids = ["renderer"]) {
  const preset = {
    id: "render",
    name: "Quality",
    description: "A preset",
    author: "Wurielle",
    notes: ["Read first"],
    launchOptions: ids.map((launchOptionId) => ({
      recipeId: "renderer",
      launchOptionId,
    })),
  }
  api.read_store_json.mockImplementation(async ({ url }) => ({
    status: 200,
    body: url.includes("%2A")
      ? []
      : url.includes("api.github.com")
        ? [{ type: "file", name: "render.json" }]
        : url.includes("recipes.json")
          ? [sampleRecipe]
          : preset,
  }))
}

test("details and Presets search independently, clear on navigation and keep recipe results separate", async () => {
  const api = start()
  mockQualityPreset(api)
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        launchOptionFactory({ name: "Quality limit", group: "Graphics" }),
      ],
    }),
  )
  await openEditor()
  searchOptions("   ")
  expect(api.read_store_json).not.toHaveBeenCalled()
  searchOptions("  uALi  ")
  expect(section("Local").getByLabelText("Quality limit")).toBeTruthy()
  await screen.findByLabelText("Use Quality")
  expect(screen.queryByLabelText("Preset actions")).toBeNull()
  searchOptions("limit")
  expect(screen.queryByText("Game presets")).toBeNull()
  expect(screen.queryByText(/No matching/)).toBeNull()
  searchOptions("Renderer pack")
  expect(
    screen.getByText("No matching launch options or presets."),
  ).toBeTruthy()
  expect(screen.queryByText("Renderer pack")).toBeNull()
  searchOptions("")
  expect(editor().value).toBe("-current")
  searchOptions("Quality")
  await selectGroup("Presets")
  const search = () =>
    screen.getByRole<HTMLInputElement>("searchbox", { name: "Search presets" })
  expect(search().value).toBe("")
  const header = search().closest("header")!
  expect(getComputedStyle(header).position).toBe("sticky")
  expect(header.contains(button("Refresh presets"))).toBe(true)
  expect(header.contains(button("Preset actions"))).toBe(true)
  document.documentElement.scrollTop = 140
  fireEvent.keyDown(window, { key: "f", metaKey: true })
  expect(document.activeElement).toBe(search())
  const filter = (value: string) =>
    fireEvent.change(search(), { target: { value } })
  filter("limit")
  expect(document.documentElement.scrollTop).toBe(0)
  expect(screen.getByText("No matching presets.")).toBeTruthy()
  expect(screen.queryByLabelText("Quality limit")).toBeNull()
  expect(screen.queryByText("Game presets")).toBeNull()
  filter("  ALi ")
  expect(button("Use Quality")).toBeTruthy()
  filter("zzz")
  clearSearch(search())
  expect(button("Use Quality")).toBeTruthy()
  expect(api.read_store_json).toHaveBeenCalledTimes(3)
  filter("zzz")
  await selectGroup("Local")
  expect(editor().value).toBe("-current")
  await selectGroup("Presets")
  expect(button("Use Quality")).toBeTruthy()
  filter("zzz")
  expect(screen.queryByLabelText("Use Quality")).toBeNull()
  expect(screen.getByText("No matching presets.")).toBeTruthy()
  fireEvent.click(button("Back to apps"))
  fireEvent.click(
    await screen.findByLabelText("Edit launch options for Lighthouse"),
  )
  await waitForOptions("-current")
  api.read_store_json.mockResolvedValue({ status: 404 })
  searchOptions("Quality")
  await waitFor(() =>
    expect(screen.queryByLabelText("Loading presets")).toBeNull(),
  )
  expect(screen.getByLabelText("Quality limit")).toBeTruthy()
  expect(screen.queryByText(/No matching/)).toBeNull()
  expect(screen.queryByText("Use")).toBeNull()
  await selectGroup("Presets")
  expect(search().value).toBe("")
  expect(api.save_launch_options).not.toHaveBeenCalled()
}, 20000)

test("game presets recover missing recipes without selecting them and reset only the current app after applying", async () => {
  // jsdom has no layout. Chakra checks button dimensions before moving focus.
  vi.spyOn(HTMLButtonElement.prototype, "offsetWidth", "get").mockReturnValue(
    80,
  )
  const api = start()
  mockQualityPreset(api)
  const key = "dlo.desktop.steam.1234"
  const read = () => JSON.parse(localStorage.getItem(key)!)
  localStorage.setItem(
    key,
    JSON.stringify({
      profiles: {
        "201": { state: { show: true }, originalLaunchOptions: "-keep" },
      },
      launchOptions: [],
    }),
  )
  await openEditor()
  searchOptions("Quality")
  fireEvent.click(await screen.findByText("Use"))
  await screen.findByText("Read first")
  const heading = within(screen.getByRole("dialog")).getByRole("heading")
  const title = within(heading).getByText("Quality Preset")
  expect(getComputedStyle(title.parentElement!).gap).toBe("0")
  expect(getComputedStyle(title.nextElementSibling!).lineHeight).toBe(
    "var(--chakra-line-heights-moderate)",
  )
  expect(title.nextElementSibling?.textContent).toBe("Wurielle")
  expect(within(heading).getByLabelText("Verified author")).toBeTruthy()
  fireEvent.click(await screen.findByText("Add Renderer pack recipe"))
  const review = await recipeReview()
  fireEvent.click(review.getByRole("button", { name: "Add to Launch Options" }))
  await screen.findByText("Apply preset")
  await expectSuccessToast(
    "Recipe imported",
    "Renderer pack recipe has been imported.",
  )
  expect(screen.getByRole("dialog").contains(title)).toBe(true)
  expect(screen.queryByText(/Applied Quality preset/)).toBeNull()
  expect(
    read().launchOptions.map(
      (v: { requireExplicitSelection: boolean }) => v.requireExplicitSelection,
    ),
  ).toEqual([true, true])
  expect(read().profiles["100"].state).toEqual({})
  fireEvent.click(button("Apply preset"))
  await expectSuccessToast("Applied Quality preset", "1 launch option applied")
  await screen.findByLabelText("Preset selected")
  await waitFor(() => expect(read().profiles["100"].state.renderer).toBe(true))
  await selectGroup("Presets")
  fireEvent.change(screen.getByLabelText("Search presets"), {
    target: { value: "qual" },
  })
  async function openPresetReset() {
    fireEvent.click(button("Preset actions"))
    fireEvent.click(
      await screen.findByText("Reset launch options selection", {
        selector: '[data-part="item-text"]',
      }),
    )
    return resetSelectionPrompt()
  }
  const cancel = await openPresetReset()
  fireEvent.click(cancel.getByText("Cancel"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(read().profiles["100"].state.renderer).toBe(true)
  expect(screen.getByLabelText("Preset selected")).toBeTruthy()
  const confirm = await openPresetReset()
  fireEvent.click(confirm.getByText("Reset"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  await waitFor(() => expect(read().profiles["100"].state).toEqual({}))
  expect(read().profiles["100"].originalLaunchOptions).toBe("-current")
  expect(read().profiles["201"].state).toEqual({ show: true })
  await waitFor(() =>
    expect(screen.queryByLabelText("Preset selected")).toBeNull(),
  )
  fireEvent.click(button("Preset actions"))
  fireEvent.click(
    await screen.findByText("Open recipe store", {
      selector: '[data-part="item-text"]',
    }),
  )
  await screen.findByText("Add recipe store")
}, 25000)

test("Apply preset anyway only reports eligible choices after a confirmed save", async () => {
  const api = start({ ...library, usesRunner: true })
  mockQualityPreset(api, ["first", "second", "global", "renderer"])
  api.get_live_launch_options.mockResolvedValue("~/.dlo/run %command%")
  api.read_runner.mockResolvedValue({
    home: "/fixture",
    ready: true,
    settings: JSON.stringify({
      profiles: { 100: { originalLaunchOptions: "-current" } },
      launchOptions: ["first", "second", "global"].map((id) =>
        launchOptionFactory({ id, name: id, enableGlobally: id === "global" }),
      ),
    }),
  })
  let finish!: () => void
  api.save_runner_settings
    .mockRejectedValueOnce(new Error("Fixture full"))
    .mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)))
  await openEditor()
  await selectGroup("Presets")
  fireEvent.click(await screen.findByText("Use"))
  fireEvent.click(await screen.findByText("Close"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(screen.queryByText(/Applied Quality preset/)).toBeNull()
  fireEvent.click(button("Use Quality"))
  const dialog = within(await screen.findByRole("dialog"))
  await dialog.findByText("Add Renderer pack recipe")
  const apply = dialog.getByText("Apply preset anyway")
  fireEvent.click(apply)
  await dialog.findByText("Fixture full")
  expect(screen.queryByText(/Applied Quality preset/)).toBeNull()
  fireEvent.click(apply)
  await waitFor(() => expect(api.save_runner_settings).toHaveBeenCalledTimes(2))
  expect(screen.queryByText(/Applied Quality preset/)).toBeNull()
  await act(async () => finish())
  await expectSuccessToast("Applied Quality preset", "2 launch options applied")
  expect(screen.queryByRole("dialog")).toBeNull()
  const saved = JSON.parse(
    api.save_runner_settings.mock.lastCall![0].change.settings,
  )
  expect(saved.profiles["100"].state).toEqual({ first: true, second: true })
}, 15000)

async function openAddStore(native = false) {
  const api = start(library, native)
  api.read_store_json.mockResolvedValue({ status: 200, body: [] })
  await screen.findByText("Skylight")
  fireEvent.click(button("Recipe store"))
  fireEvent.click(await screen.findByText("Stores"))
  fireEvent.click(button("Add recipe store"))
  return api
}

function mockClipboardGrant() {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true)
  const query = vi
    .fn()
    .mockResolvedValue(Object.assign(new EventTarget(), { state: "granted" }))
  const readText = vi.fn().mockImplementationOnce(async () => {
    focus.mockReturnValue(false)
    fireEvent.blur(window)
    throw new DOMException("Document is not focused.", "NotAllowedError")
  })
  Object.defineProperties(navigator, {
    clipboard: { configurable: true, value: { readText } },
    permissions: { configurable: true, value: { query } },
  })
  return {
    readText,
    query,
    refocus() {
      focus.mockReturnValue(true)
      fireEvent.focus(window)
    },
  }
}

test.each([false, true])(
  "Add recipe store completes the first paste when focus returns after a grant (native=%s)",
  async (native) => {
    const api = await openAddStore(native)
    const libraryReads = api.get_library.mock.calls.length
    const input = catalogInput("Store URL")
    const { readText, query, refocus } = mockClipboardGrant()
    const url = "https://example.test/manifest"
    readText.mockResolvedValue("  " + url + "\n")

    fireEvent.click(button("Paste from clipboard"))
    expect(readText).toHaveBeenCalledTimes(1)
    await waitFor(() =>
      expect(query).toHaveBeenCalledWith({ name: "clipboard-read" }),
    )
    expect(input.disabled).toBe(true)
    expect(readText).toHaveBeenCalledTimes(1)
    refocus()
    await waitFor(() => expect(input.value).toBe(url))
    expect(readText).toHaveBeenCalledTimes(2)
    expect(button("Add store").disabled).toBe(false)
    expect(api.get_library).toHaveBeenCalledTimes(libraryReads)
  },
)

test("closing Add recipe store before refocus cancels the paste", async () => {
  await openAddStore()
  const { readText, query, refocus } = mockClipboardGrant()
  fireEvent.click(button("Paste from clipboard"))
  await waitFor(() => expect(query).toHaveBeenCalledTimes(1))
  fireEvent.click(button("Close"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  await act(async () => refocus())
  expect(readText).toHaveBeenCalledTimes(1)
})

test("failed pastes keep the Store URL editable and allow another paste", async () => {
  await openAddStore()
  const input = catalogInput("Store URL")
  fillCatalog("Store URL", "draft")
  const paste = button("Paste from clipboard")
  fireEvent.click(paste)
  await screen.findByText(
    "Clipboard reading is unavailable. Paste into the URL field.",
  )
  expect(input.value).toBe("draft")

  const readText = vi
    .fn()
    .mockRejectedValueOnce(new DOMException("Denied", "NotAllowedError"))
    .mockResolvedValueOnce("  ")
    .mockResolvedValueOnce("https://example.test/store.json")
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { readText },
  })
  fireEvent.click(paste)
  await screen.findByText(/Denied/)
  expect(input.value).toBe("draft")
  fillCatalog("Store URL", "edited")
  fireEvent.click(paste)
  await screen.findByText("Clipboard is empty.")
  expect(input.value).toBe("edited")
  fireEvent.click(paste)
  await waitFor(() =>
    expect(input.value).toBe("https://example.test/store.json"),
  )
  expect(screen.queryByText("Clipboard is empty.")).toBeNull()
  expect(readText).toHaveBeenCalledTimes(3)
})

test("extensionless store URLs validate metadata, disambiguate branches and preserve reorder across visits", async () => {
  const api = start()
  const url = "https://example.test/manifest"
  const store = {
    name: "Decky Launch Options Recipes",
    description: "Another store",
    type: "github",
    github: { repository: "example/recipes", branch: "stable" },
  }
  api.read_store_json.mockImplementation(async (input) =>
    input.url === url
      ? { status: 200, body: store }
      : { status: 200, body: [] },
  )
  await screen.findByText("Skylight")
  fireEvent.click(button("Recipe store"))
  fireEvent.click(await screen.findByText("Stores"))
  fireEvent.click(button("Add recipe store"))
  fillCatalog("Store URL", "file:///test")
  fireEvent.click(button("Add store"))
  const input = catalogInput("Store URL")
  const error = await screen.findByText(
    "Enter an HTTP or HTTPS URL to a store JSON file.",
  )
  expect(input.nextElementSibling).toBe(error)
  expect(input.getAttribute("aria-describedby")).toBe(error.id)
  expect(input.getAttribute("aria-invalid")).toBe("true")
  fillCatalog("Store URL", url)
  expect(error.isConnected).toBe(false)
  api.read_store_json.mockResolvedValueOnce({
    status: 200,
    body: { name: "Invalid" },
  })
  fireEvent.click(button("Add store"))
  const responseError = await screen.findByText("Invalid store schema.")
  expect(getComputedStyle(responseError).textAlign).toBe("center")
  expect(input.hasAttribute("aria-describedby")).toBe(false)
  expect(input.hasAttribute("aria-invalid")).toBe(false)
  fireEvent.click(button("Add store"))
  const stable = await screen.findByText(
    "Decky Launch Options Recipes (stable)",
  )
  expect(button("Decky Launch Options Recipes (dev)")).toBeTruthy()
  const [first, move] = screen.getAllByRole<HTMLButtonElement>("button", {
    name: "Move Decky Launch Options Recipes up",
  })
  const down = screen.getAllByRole<HTMLButtonElement>("button", {
    name: "Move Decky Launch Options Recipes down",
  })
  expect(first.disabled).toBe(true)
  expect(down[1].disabled).toBe(true)
  expect(move.nextElementSibling).toBe(down[1])
  expect(getComputedStyle(move.parentElement!).gap).toBe(
    "var(--chakra-spacing-2)",
  )
  fireEvent.click(move)
  expect(document.activeElement?.getAttribute("aria-label")).toBe(
    "Move Decky Launch Options Recipes down",
  )
  fireEvent.click(button("All apps"))
  await screen.findByText("Skylight")
  expect(stable.isConnected).toBe(false)
  fireEvent.click(button("Recipe store"))
  expect(
    getComputedStyle(await screen.findByText("No recipes found.")).textAlign,
  ).toBe("center")
  expect(
    button("Decky Launch Options Recipes (stable)").getAttribute(
      "aria-pressed",
    ),
  ).toBe("true")
  expect(api.save_runner_catalog).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
}, 20000)

test("only explicit Off highlights a preset switch command and selection reset returns it to inactive", async () => {
  // jsdom has no layout. Chakra checks button dimensions before moving focus.
  vi.spyOn(HTMLButtonElement.prototype, "offsetWidth", "get").mockReturnValue(
    80,
  )
  localStorage.setItem(
    "dlo.desktop.preferences",
    JSON.stringify({ showCommands: true }),
  )
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [
        {
          id: "sample",
          name: "Sample",
          on: "-on",
          off: "-off",
          requireExplicitSelection: true,
        },
      ],
    }),
  )
  start()
  await openEditor()
  const off = () => screen.getByText("OFF: -off").style.color
  expect(off()).toBe("")
  fireEvent.click(screen.getByText("Sample"))
  await waitFor(() =>
    expect(screen.getByText("ON: -on").style.color).toBe("var(--dlo-emphasis)"),
  )
  fireEvent.click(screen.getByText("Sample"))
  await waitFor(() => expect(off()).toBe("var(--dlo-emphasis)"))
  fireEvent.click(button("Advanced"))
  const trigger = await screen.findByRole("button", {
    name: "Reset launch options selection",
  })
  fireEvent.click(trigger)
  const prompt = await resetSelectionPrompt()
  fireEvent.keyDown(prompt.getByText("Cancel"), { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(
    JSON.parse(localStorage.getItem("dlo.desktop.steam.1234")!).profiles["100"]
      .state,
  ).toEqual({ sample: false })
  fireEvent.click(trigger)
  fireEvent.click((await resetSelectionPrompt()).getByText("Reset"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  fireEvent.click(screen.getByText("Local"))
  await screen.findByText("OFF: -off")
  await waitFor(() => expect(off()).toBe(""))
}, 20000)

const shortcut = {
  ...game,
  name: "Orbit",
  appId: 3123456789,
  shortcutId: "opaque",
  launchOptions: "run org.example.Orbit -- @@u @@",
}

test("distinguishes dated Steam apps from unplayed shortcuts in the native library and details", async () => {
  const name = "Steam-powered ".repeat(12) + "shortcut"
  const api = start(
    { ...library, games: [game, { ...shortcut, name, lastPlayed: 0 }] },
    true,
  )
  const date = new Date(game.lastPlayed * 1000).toLocaleDateString()
  await screen.findByText(name)
  const card = button(`Edit launch options for ${name}`).closest("article")!
  fireEvent.load(card.querySelector("img")!)
  for (const view of ["Grid view", "List view"]) {
    fireEvent.click(button(view))
    expect(card.querySelectorAll("img")).toHaveLength(1)
    expect(screen.getByText(`Steam · ${date}`)).toBeTruthy()
    const metadata = screen.getByText("Shortcut · Never played")
    expect(metadata.parentElement!.querySelector("svg")).toBeNull()
  }
  fireEvent.click(button(`Edit launch options for ${name}`))
  const id = await screen.findByText(`App ID ${shortcut.appId}`)
  expect(within(id.parentElement!).getByText("Shortcut")).toBeTruthy()
  expect(id.parentElement!.querySelector("svg")).toBeNull()
  expect(screen.getByRole("heading", { name })).toBeTruthy()
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("filters shortcuts, applies the literal runner once and reopens the saved executable override", async () => {
  const api = start({ ...library, usesRunner: true, games: [game, shortcut] })
  let current = shortcut.launchOptions
  let serialized: string | null = null
  api.read_runner.mockImplementation(async () => ({
    home: "/home/test",
    settings: serialized,
    ready: false,
  }))
  api.get_live_launch_options.mockImplementation(async () => current)
  api.save_runner_settings.mockImplementation(async ({ change }) => {
    serialized = change.settings
  })
  api.save_launch_options.mockImplementation(
    async ({ appId, launchOptions }) => ({
      appId,
      savedValue: (current = launchOptions),
    }),
  )
  await screen.findByText("Orbit")
  const date = new Date(shortcut.lastPlayed * 1000).toLocaleDateString()
  for (const view of ["Grid view", "List view"]) {
    fireEvent.click(button(view))
    fireEvent.click(button("Steam 1"))
    expect(screen.queryByText("Orbit")).toBeNull()
    fireEvent.click(button("All apps"))
    expect(screen.getByText("Orbit")).toBeTruthy()
    expect(screen.getByText(`Shortcut · ${date}`)).toBeTruthy()
  }
  fireEvent.click(button("Edit launch options for Orbit"))
  await screen.findByText("Inactive")
  const target = {
    appId: shortcut.appId,
    activeUser: 1234,
    shortcutId: shortcut.shortcutId,
  }
  expect(api.get_live_launch_options).toHaveBeenCalledExactlyOnceWith(target)
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  fireEvent.click(button("Open app folder"))
  expect(api.open_app_folder).toHaveBeenCalledWith(target)
  await selectGroup("Advanced")
  fireEvent.click(screen.getByText("Enable %command% override"))
  const field =
    await screen.findByLabelText<HTMLInputElement>("Override command")
  fireEvent.change(field, { target: { value: "manual" } })
  await waitFor(() => expect(field.value).toBe("manual"))
  api.pick_file
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce("/opt/Game Beta/Orbit")
  fireEvent.click(button("Browse"))
  await waitFor(() => expect(api.pick_file).toHaveBeenCalledOnce())
  await waitFor(() => expect(button("Browse").disabled).toBe(false))
  expect(field.value).toBe("manual")
  fireEvent.click(button("Browse"))
  await waitFor(() => expect(field.value).toBe("'/opt/Game Beta/Orbit'"))
  expect(api.save_launch_options).not.toHaveBeenCalled()
  fireEvent.click(button("Apply"))
  await screen.findByText("Applied DLO command")
  expect(api.save_launch_options).toHaveBeenCalledExactlyOnceWith({
    ...target,
    expectedValue: shortcut.launchOptions,
    expectedSettings: serialized,
    launchOptions: "~/.dlo/run %command%",
  })
  expect(api.runner_history).toHaveBeenCalledWith({
    ...target,
    operation: { action: "save", command: shortcut.launchOptions },
  })
  expect(api.save_runner_settings.mock.lastCall![0].change).toMatchObject({
    ...target,
    managed: true,
  })
  expect(JSON.parse(serialized!).profiles[shortcut.appId]).toMatchObject({
    originalLaunchOptions: shortcut.launchOptions,
    overrideCommandEnabled: true,
    overrideCommand: field.value,
  })
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull()
  fireEvent.click(button("Back to apps"))
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Orbit",
    }),
  )
  await waitForOptions(shortcut.launchOptions)
  expect(screen.queryByText("Inactive")).toBeNull()
  api.preview_command.mockResolvedValue(
    "'/opt/Game Beta/Orbit' " + shortcut.launchOptions,
  )
  openInlineCommand()
  await waitFor(() =>
    expect(inlinePreview().value).toBe(
      "'/opt/Game Beta/Orbit' " + shortcut.launchOptions,
    ),
  )
  expect(
    api.preview_command.mock.lastCall![0].settings.profiles[shortcut.appId],
  ).toMatchObject({
    overrideCommandEnabled: true,
    overrideCommand: "'/opt/Game Beta/Orbit'",
  })
  await selectGroup("Advanced")
  fireEvent.click(screen.getByText("Enable %command% override"))
  await waitFor(() =>
    expect(screen.queryByLabelText("Override command")).toBeNull(),
  )
  fireEvent.click(button("Settings"))
  expect(
    (
      await screen.findByLabelText<HTMLInputElement>(
        "Auto-manage Non-Steam App Launch Options",
      )
    ).checked,
  ).toBe(false)
  expect(api.save_launch_options).toHaveBeenCalledOnce()
}, 15000)

test("Windows shortcut blank composition stays empty in Pretty, Inline and Apply", async () => {
  const raw = '%command% "%command%"'
  const api = start({ ...library, usesRunner: true, games: [shortcut] })
  api.read_runner.mockResolvedValue({
    home: "C:\\Test",
    activeUser: library.activeUser,
    windowsCommand: '"C:\\Test\\.dlo\\run.cmd" %command%',
    settings: null,
    ready: false,
  })
  api.get_live_launch_options.mockResolvedValue(raw)
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Orbit",
    }),
  )
  await waitForOptions(raw)
  fireEvent.click(button("Current launch command"))
  const preview = screen.getByRole("region", { name: "Launch command preview" })
  expect(preview.textContent).toBe("Default")
  fireEvent.click(screen.getByRole("radio", { name: "Inline" }))
  await waitFor(() => expect(inlinePreview().value).toBe(""))
  expect(button("Copy to clipboard").disabled).toBe(true)
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  fireEvent.click(button("Apply DLO command"))
  await screen.findByText("Applied DLO command")
  expect(api.save_launch_options).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      shortcutId: shortcut.shortcutId,
      expectedValue: raw,
      launchOptions: "",
    }),
  )
  expect(api.runner_history).toHaveBeenCalledWith(
    expect.objectContaining({ operation: { action: "save", command: raw } }),
  )
  expect(screen.queryByText("Apply DLO command")).toBeNull()
  expect(inlinePreview().value).toBe("")
  expect(api.preview_command).not.toHaveBeenCalled()
})

test("keeps unavailable shortcuts read-only and the ordinary library usable", async () => {
  const readOnlyReason =
    "Live shortcut editing is unavailable. Exit the store client fully and refresh to edit shortcuts."
  const api = start({
    ...library,
    games: [game, { ...shortcut, readOnlyReason }],
    shortcutWarning: "Some shortcuts could not be loaded.",
  })
  await screen.findByText("Some shortcuts could not be loaded.")
  fireEvent.click(button("Edit launch options for Orbit"))
  await screen.findByText(readOnlyReason)
  expect(editor().readOnly).toBe(true)
  expect(screen.queryByText("Apply DLO command")).toBeNull()
  expect(button("Add launch option").disabled).toBe(true)
  fireEvent.click(button("Back to apps"))
  await openEditor()
  expect(editor().readOnly).toBe(false)
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("uses a read-only shortcut snapshot when no account can be verified", async () => {
  const api = start({ ...library, canWrite: false, games: [shortcut] })
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Orbit",
    }),
  )
  await waitForOptions(shortcut.launchOptions)
  expect(editor().readOnly).toBe(true)
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test.each([
  {
    host: "Linux",
    runner: { home: "/home/test" },
    command: "~/.dlo/run %command%",
  },
  {
    host: "Windows",
    runner: { home: "C:\\Users\\Test User", activeUser: library.activeUser },
    command:
      '"C:\\Windows\\System32\\cmd.exe" /d /v:off /s /c ""C:\\Users\\Test User\\.dlo\\run.cmd" %command%"',
  },
])(
  "copies the $host DLO command only from Settings and keeps focus on success and failure",
  async ({ host, runner, command }) => {
    const api = start({ ...library, usesRunner: true })
    api.read_runner.mockResolvedValue({
      ...runner,
      ...(host === "Windows" && { windowsCommand: command }),
      ready: true,
      settings: null,
    })
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    })
    await screen.findByText("Skylight")
    expect(screen.queryByText("Copy DLO command")).toBeNull()
    fireEvent.click(button("Settings"))
    const dialog = within(await screen.findByRole("dialog"))
    const copy = dialog.getByRole("button", { name: "Copy DLO command" })
    expect(
      dialog
        .getByRole("button", { name: "Developer options" })
        .getAttribute("aria-expanded"),
    ).toBe("false")
    const homeTab = dialog.getByRole("combobox", { name: "Home tab" })
    expect(copy.closest("fieldset")?.firstElementChild).toBe(copy)
    expect(
      copy.compareDocumentPosition(homeTab) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    act(() => copy.focus())
    fireEvent.click(copy)
    expect(api.read_runner).toHaveBeenCalledWith({
      activeUser: library.activeUser,
    })
    expect(writeText).toHaveBeenCalledExactlyOnceWith(command)
    const success = await screen.findByText("Copied to clipboard")
    expect(success.closest('[role="status"]')?.textContent).toContain(command)
    expect(success.closest('[aria-hidden="true"]')).toBeNull()
    expect(document.activeElement).toBe(copy)
    writeText.mockRejectedValueOnce(new Error("Denied"))
    fireEvent.click(copy)
    const failure = await screen.findByText("Clipboard unavailable.")
    expect(failure.closest('[role="alert"]')?.textContent).toContain(
      "Copy failed",
    )
    expect(failure.closest('[aria-hidden="true"]')).toBeNull()
    expect(document.activeElement).toBe(copy)
    expect(api.save_runner_settings).not.toHaveBeenCalled()
    expect(api.save_launch_options).not.toHaveBeenCalled()
  },
)

test("copies the raw backup, showing loading and restore states", async () => {
  const api = start({ ...library, usesRunner: true })
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  })
  const command = "  HUD=1 %command%\r\n-x  "
  const entry = { id: "test.txt", command, date: "2026-03-10T12:01:00Z" }
  api.get_live_launch_options.mockResolvedValue("~/.dlo/run %command%")
  api.read_runner.mockResolvedValue({
    home: "/home/test",
    settings: JSON.stringify({
      profiles: { 100: { originalLaunchOptions: "-current" } },
    }),
    ready: false,
  })
  let resolveList!: (rows: (typeof entry)[]) => void
  api.runner_history.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveList = resolve
    }),
  )
  await openEditor()
  await selectGroup("Advanced")
  fireEvent.click(button("Backups actions"))
  fireEvent.click(await screen.findByText("Show"))
  await screen.findByText("Loading backups...")
  await act(async () => resolveList([entry]))
  const modal = within(await screen.findByRole("dialog"))
  const trigger = await modal.findByLabelText(/^Backup actions for /)
  fireEvent.click(trigger)
  fireEvent.click(await modal.findByText("Copy to clipboard"))
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(command))
  await screen.findByText("Copied to clipboard")
  writeText.mockRejectedValueOnce(new Error("Denied"))
  fireEvent.click(trigger)
  fireEvent.click(await modal.findByText("Copy to clipboard"))
  const failure = await screen.findByText("Clipboard unavailable.")
  expect(failure.closest('[role="alert"]')).toBeTruthy()
  expect(failure.closest('[aria-hidden="true"]')).toBeNull()
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  let finish!: () => void
  api.save_runner_settings.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve
    }),
  )
  fireEvent.click(trigger)
  fireEvent.click(await modal.findByText("Restore"))
  await modal.findByText("Restoring backup...")
  await act(async () => finish())
  await screen.findByText("Backup restored")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
}, 10000)

test("opens developer logs on demand, handles cancellation, truncation and read failures", async () => {
  const api = start({ ...library, usesRunner: true })
  api.read_runner.mockResolvedValue({
    home: "/home/test",
    settings: null,
    ready: false,
  })
  await screen.findByText("Skylight")
  fireEvent.click(button("Settings"))
  fireEvent.click(
    await screen.findByRole("button", { name: "Developer options" }),
  )
  expect(api.get_debug_log).not.toHaveBeenCalled()
  api.get_debug_log
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce("example run")
  const close = async (name: string) => {
    fireEvent.click(await screen.findByRole("button", { name: "Close" }))
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name })).toBeNull(),
    )
  }
  fireEvent.click(button("Open run log"))
  await screen.findByText("No run log found. Launch a game to generate one.")
  await close("Open run log")
  fireEvent.click(button("Open run log"))
  await screen.findByText("example run")
  await close("Open run log")
  api.pick_log_file.mockResolvedValueOnce(null).mockResolvedValue("orbit.log")
  api.read_log_file
    .mockResolvedValueOnce({
      path: "orbit.log",
      content: "test tail",
      truncated: true,
    })
    .mockRejectedValueOnce("Missing")
  const label = "Browse recipe logs"
  fireEvent.click(button(label))
  await waitFor(() => expect(button(label).disabled).toBe(false))
  expect(api.read_log_file).not.toHaveBeenCalled()
  fireEvent.click(button(label))
  await screen.findByText("test tail")
  expect(api.read_log_file).toHaveBeenCalledWith({ path: "orbit.log" })
  expect(
    screen.getByText(
      "Showing the latest 1 MiB of this log. Older content is omitted.",
    ),
  ).toBeTruthy()
  await close(label)
  fireEvent.click(button(label))
  await screen.findByText("Could not open log: Missing")
  expect(api.save_launch_options).not.toHaveBeenCalled()
}, 15000)

const windowsRunner = {
  home: "C:\\Test",
  activeUser: library.activeUser,
  windowsCommand:
    '"C:\\Windows\\System32\\cmd.exe" /d /v:off /s /c ""C:\\Test\\.dlo\\run.cmd" %command%"',
  settings: JSON.stringify({ profiles: {} }),
  ready: true,
}

test.each([
  { name: "exact", value: windowsRunner.windowsCommand, writable: true },
  {
    name: "ambiguous",
    value: windowsRunner.windowsCommand + " -flag",
    writable: true,
  },
  { name: "read-only", value: "", writable: false },
])(
  "Windows $name game field does not offer Inactive Apply",
  async ({ value, writable }) => {
    const api = start(
      { ...library, usesRunner: true, canWrite: writable },
      true,
    )
    api.read_runner.mockResolvedValue(windowsRunner)
    api.get_live_launch_options.mockResolvedValue(value)
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Edit launch options for Skylight",
      }),
    )
    await waitForOptions("")
    expect(api.get_live_launch_options).toHaveBeenCalledExactlyOnceWith({
      appId: game.appId,
      activeUser: library.activeUser,
      ...(writable && { requireAuthoritative: true }),
    })
    expect(screen.queryByText("Inactive")).toBeNull()
    expect(screen.queryByText("Apply DLO command")).toBeNull()
    fireEvent.click(button("Run"))
    await waitFor(() =>
      expect(api.run_app).toHaveBeenCalledExactlyOnceWith({
        appId: game.appId,
        ...(writable && { activeUser: library.activeUser }),
      }),
    )
    expect(api.runner_history).not.toHaveBeenCalled()
    expect(api.save_runner_settings).not.toHaveBeenCalled()
    expect(api.save_launch_options).not.toHaveBeenCalled()
  },
)

test("Windows direct shortcuts have no missing launcher warning with automation on", async () => {
  localStorage.setItem(
    "dlo.desktop.preferences",
    JSON.stringify({ autoManageByScope: { "steam-non-steam": true } }),
  )
  const api = start({ ...library, usesRunner: true, games: [shortcut] }, true)
  api.read_runner.mockResolvedValue(windowsRunner)
  api.get_live_launch_options.mockResolvedValue(shortcut.launchOptions)
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Orbit",
    }),
  )
  await waitForOptions(shortcut.launchOptions)
  expect(api.get_live_launch_options).toHaveBeenCalledExactlyOnceWith({
    appId: shortcut.appId,
    shortcutId: shortcut.shortcutId,
    activeUser: library.activeUser,
  })
  expect(screen.queryByText("Inactive")).toBeNull()
  await selectGroup("Advanced")
  expect(button("Apply").disabled).toBe(false)
  fireEvent.click(button("Run"))
  await waitFor(() =>
    expect(api.run_app).toHaveBeenCalledExactlyOnceWith(shortcutIdentity),
  )
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

// Rechecks must see only the last acknowledged Steam field and profile.
const linuxRunner = { home: "/home/test", settings: null, ready: true }
const gameIdentity = { appId: game.appId, activeUser: library.activeUser }
const shortcutIdentity = {
  appId: shortcut.appId,
  activeUser: library.activeUser,
  shortcutId: shortcut.shortcutId,
}
function startLauncher(
  field: string,
  runner: {
    home: string
    settings: string | null
    ready: boolean
    windowsCommand?: string
  } = windowsRunner,
  target: typeof game = game,
) {
  const api = start(
    { ...library, usesRunner: true, ipcConnected: true, games: [target] },
    true,
  )
  let settings = runner.settings
  api.read_runner.mockImplementation(async () => ({
    ...runner,
    activeUser: library.activeUser,
    settings,
  }))
  api.get_live_launch_options.mockImplementation(async () => field)
  api.save_runner_settings.mockImplementation(async ({ change }) => {
    settings = change.settings
  })
  api.save_launch_options.mockImplementation(
    async ({ appId, launchOptions }) => {
      field = launchOptions
      return { appId, savedValue: field }
    },
  )
  return api
}

function pauseWrite() {
  let resume!: () => void
  const pending = new Promise<void>((resolve) => {
    resume = resolve
  })
  return { pending, resume }
}

function delaySteam(api: ReturnType<typeof start>) {
  const { pending, resume } = pauseWrite()
  const save = api.save_launch_options.getMockImplementation()!
  api.save_launch_options.mockImplementationOnce(async (args) => {
    await pending
    return save(args)
  })
  return resume
}

async function visit(target: typeof game, original: string) {
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for " + target.name,
    }),
  )
  await waitForOptions(original)
}

test("visiting Soul Hackers 2 silently installs the exact Windows launcher on an empty live field with no profile", async () => {
  const target = {
    ...game,
    name: "Soul Hackers 2",
    launchOptions: windowsRunner.windowsCommand,
  }
  const api = startLauncher("", windowsRunner, target)
  await visit(target, "")
  await waitFor(() => expect(api.save_launch_options).toHaveBeenCalledOnce())
  expect(api.get_live_launch_options).toHaveBeenCalledExactlyOnceWith({
    ...gameIdentity,
    requireAuthoritative: true,
  })
  expect(api.save_runner_settings).toHaveBeenCalledOnce()
  const { change } = api.save_runner_settings.mock.calls[0][0]
  expect(change).toMatchObject({
    ...gameIdentity,
    expectedValue: "",
    expectedSettings: windowsRunner.settings,
    managed: true,
    originals: [],
  })
  expect(api.runner_history).not.toHaveBeenCalled()
  expect(api.save_runner_settings.mock.invocationCallOrder[0]).toBeLessThan(
    api.save_launch_options.mock.invocationCallOrder[0],
  )
  expect(api.save_launch_options).toHaveBeenCalledExactlyOnceWith({
    ...gameIdentity,
    expectedValue: "",
    expectedSettings: change.settings,
    launchOptions: windowsRunner.windowsCommand,
  })
  expect(screen.queryByText("Applied DLO command")).toBeNull()
  expect(screen.queryByText("Inactive")).toBeNull()
  expect(screen.queryByText("Apply DLO command")).toBeNull()
  await selectGroup("Advanced")
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull()
  expect(api.save_launch_options).toHaveBeenCalledOnce()
})

test.each([game, shortcut])(
  "Linux visit backs up $name before Apply and details Run joins the pending write",
  async (target) => {
    localStorage.setItem(
      "dlo.desktop.preferences",
      JSON.stringify({
        autoManageByAccount: {
          "steam.1234": { steam: true, "steam-non-steam": true },
        },
      }),
    )
    const original = '  LANG=en_US %command% --save "slot 2"  '
    const api = startLauncher(original, linuxRunner, target)
    const resume = delaySteam(api)
    const identity = target === game ? gameIdentity : shortcutIdentity
    await visit(target, original)
    await waitFor(() => expect(api.save_launch_options).toHaveBeenCalledOnce())
    expect(api.runner_history).toHaveBeenCalledExactlyOnceWith({
      ...identity,
      operation: { action: "save", command: original },
    })
    expect(api.runner_history.mock.invocationCallOrder[0]).toBeLessThan(
      api.save_runner_settings.mock.invocationCallOrder[0],
    )
    const { change } = api.save_runner_settings.mock.calls[0][0]
    expect(change).toMatchObject({
      ...identity,
      managed: true,
      expectedValue: original,
      expectedSettings: null,
      originals: [original],
    })
    expect(
      JSON.parse(change.settings).profiles[target.appId].originalLaunchOptions,
    ).toBe(original)
    expect(api.save_runner_settings.mock.invocationCallOrder[0]).toBeLessThan(
      api.save_launch_options.mock.invocationCallOrder[0],
    )
    expect(api.save_launch_options).toHaveBeenCalledExactlyOnceWith({
      ...identity,
      expectedValue: original,
      expectedSettings: change.settings,
      launchOptions: "~/.dlo/run %command%",
    })
    expect(screen.queryByText("Inactive")).toBeNull()
    await act(async () => fireEvent.click(button("Run")))
    expect(api.run_app).not.toHaveBeenCalled()
    await act(async () => resume())
    await waitFor(() =>
      expect(api.run_app).toHaveBeenCalledExactlyOnceWith(identity),
    )
    expect(api.save_runner_settings).toHaveBeenCalledOnce()
    expect(api.save_launch_options).toHaveBeenCalledOnce()
    expect(screen.queryByText("Inactive")).toBeNull()
    expect(screen.queryByText("Applied DLO command")).toBeNull()
  },
)

test.each(["Grid view", "List view"])(
  "%s Run waits for verified Windows Apply and launches only once for the current account",
  async (view) => {
    const api = startLauncher("")
    await screen.findByText("Skylight")
    fireEvent.click(button(view))
    const resume = delaySteam(api)
    const run = button("Run Skylight")
    fireEvent.click(run)
    fireEvent.click(run)
    await waitFor(() => expect(api.save_launch_options).toHaveBeenCalledOnce())
    expect(api.get_live_launch_options).toHaveBeenCalledWith({
      ...gameIdentity,
      requireAuthoritative: true,
    })
    expect(api.run_app).not.toHaveBeenCalled()
    expect(api.save_launch_options).toHaveBeenCalledWith({
      ...gameIdentity,
      expectedValue: "",
      expectedSettings:
        api.save_runner_settings.mock.calls[0][0].change.settings,
      launchOptions: windowsRunner.windowsCommand,
    })
    await act(async () => resume())
    await waitFor(() =>
      expect(api.run_app).toHaveBeenCalledExactlyOnceWith(gameIdentity),
    )
    expect(api.save_runner_settings).toHaveBeenCalledOnce()
    expect(api.save_launch_options).toHaveBeenCalledOnce()
    expect(screen.queryByText("Applied DLO command")).toBeNull()
  },
)

test.each(["read", "settings", "Steam"])(
  "grid Run stops on a failed %s check and allows a fresh attempt",
  async (step) => {
    const api = startLauncher("")
    await screen.findByText("Skylight")
    if (step === "read")
      api.get_live_launch_options.mockRejectedValueOnce("Stale field")
    if (step === "settings")
      api.save_runner_settings.mockRejectedValueOnce("Stale catalog")
    if (step === "Steam")
      api.save_launch_options.mockRejectedValueOnce("Stale command")
    fireEvent.click(button("Run Skylight"))
    await screen.findByText(/Could not run Skylight.*Stale/)
    expect(api.run_app).not.toHaveBeenCalled()
    expect(api.save_runner_settings).toHaveBeenCalledTimes(
      step === "read" ? 0 : 1,
    )
    expect(api.save_launch_options).toHaveBeenCalledTimes(
      step === "Steam" ? 1 : 0,
    )
    fireEvent.click(button("Run Skylight"))
    await waitFor(() =>
      expect(api.run_app).toHaveBeenCalledExactlyOnceWith(gameIdentity),
    )
    expect(api.save_launch_options).toHaveBeenCalledTimes(
      step === "Steam" ? 2 : 1,
    )
  },
)

test("Windows Reload retries a failed live read and only shows Inactive after automatic Apply fails", async () => {
  const api = startLauncher("")
  api.get_live_launch_options.mockRejectedValueOnce("Live read failed")
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Skylight",
    }),
  )
  await screen.findByText(/Live read failed/)
  expect(screen.queryByText("Inactive")).toBeNull()
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  const { pending, resume } = pauseWrite()
  api.save_launch_options.mockImplementationOnce(async () => {
    await pending
    throw new Error("Launch options changed")
  })
  fireEvent.click(button("Reload"))
  await waitForOptions("")
  await waitFor(() => expect(api.save_launch_options).toHaveBeenCalledOnce())
  expect(
    api.get_live_launch_options.mock.calls.map(
      ([args]) => args.requireAuthoritative,
    ),
  ).toEqual([true, true])
  expect(screen.queryByText("Inactive")).toBeNull()
  fireEvent.click(button("Run"))
  await act(async () => resume())
  await screen.findByText(/Failed to apply DLO command.*Launch options changed/)
  expect(api.run_app).not.toHaveBeenCalled()
  expect(screen.getByText("Inactive")).toBeTruthy()
  expect(
    screen.getByText(
      "The DLO command is missing from this app's launch options.",
    ),
  ).toBeTruthy()
  const apply = button("Apply DLO command")
  expect(apply.disabled).toBe(false)
  fireEvent.click(apply)
  fireEvent.click(apply)
  await screen.findByText("Applied DLO command")
  expect(api.save_launch_options).toHaveBeenCalledTimes(2)
  expect(api.save_launch_options).toHaveBeenLastCalledWith(
    expect.objectContaining({
      ...gameIdentity,
      expectedValue: "",
      launchOptions: windowsRunner.windowsCommand,
    }),
  )
  expect(screen.queryByText("Inactive")).toBeNull()
  expect(screen.queryByText("Apply DLO command")).toBeNull()
})

test("browsing a writable native library and opening settings and the catalog never prepares a launcher", async () => {
  const api = startLauncher("")
  await screen.findByText("Skylight")
  fireEvent.focus(window)
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Sky" } })
  fireEvent.click(button("Refresh library"))
  await waitFor(() => expect(button("Refresh library").disabled).toBe(false))
  fireEvent.click(button("Settings"))
  await screen.findByRole("dialog")
  fireEvent.click(button("Close settings"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  fireEvent.click(button(mergeNav))
  await screen.findByText("New merge")
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
  expect(api.runner_history).not.toHaveBeenCalled()
  expect(api.save_runner_catalog).not.toHaveBeenCalled()
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test.each(["mangohud ~/.dlo/run %command%", '"$HOME"/.dlo/run %command%'])(
  "Linux preserves %s on visit, preview and Run",
  async (field) => {
    const api = startLauncher(field, linuxRunner)
    await visit(game, "")
    expect(screen.queryByText("Inactive")).toBeNull()
    openInlineCommand()
    await waitFor(() => expect(api.preview_command).toHaveBeenCalled())
    fireEvent.click(button("Run"))
    await waitFor(() =>
      expect(api.run_app).toHaveBeenCalledExactlyOnceWith(gameIdentity),
    )
    expect(api.runner_history).not.toHaveBeenCalled()
    expect(api.save_runner_settings).not.toHaveBeenCalled()
    expect(api.save_launch_options).not.toHaveBeenCalled()
  },
)

test("a late native details read cannot prepare a launcher after leaving the page", async () => {
  const api = startLauncher("")
  const { pending, resume } = pauseWrite()
  api.get_live_launch_options.mockReturnValueOnce(pending.then(() => "-stale"))
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Skylight",
    }),
  )
  await waitFor(() =>
    expect(api.get_live_launch_options).toHaveBeenCalledOnce(),
  )
  fireEvent.click(button("All apps"))
  await screen.findByRole("heading", { name: "All apps" })
  await act(async () => resume())
  expect(api.runner_history).not.toHaveBeenCalled()
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("grid Run honors a new per-app opt-out from the fresh native profile", async () => {
  const api = startLauncher("")
  await screen.findByText("Skylight")
  api.read_runner.mockResolvedValueOnce({
    ...windowsRunner,
    settings: JSON.stringify({
      profiles: { 100: { disableAutoManageLaunchOptions: true } },
    }),
  })
  fireEvent.click(button("Run Skylight"))
  await waitFor(() =>
    expect(api.run_app).toHaveBeenCalledExactlyOnceWith({ appId: game.appId }),
  )
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
  expect(api.runner_history).not.toHaveBeenCalled()
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("grid Run checks the account again before preparing the command", async () => {
  const api = startLauncher("")
  await screen.findByText("Skylight")
  api.read_runner.mockResolvedValueOnce({ ...windowsRunner, activeUser: 1235 })
  fireEvent.click(button("Run Skylight"))
  await screen.findByText(/Could not run Skylight.*Library changed/)
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
  expect(api.runner_history).not.toHaveBeenCalled()
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  expect(api.run_app).not.toHaveBeenCalled()
})

test("details Run reinstalls a removed launcher without erasing the saved Original", async () => {
  const api = startLauncher(windowsRunner.windowsCommand, {
    ...windowsRunner,
    settings: JSON.stringify({
      profiles: { 100: { originalLaunchOptions: "-current" } },
    }),
  })
  await openEditor()
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  api.get_live_launch_options.mockResolvedValueOnce("")
  fireEvent.click(button("Run"))
  await waitFor(() =>
    expect(api.run_app).toHaveBeenCalledExactlyOnceWith(gameIdentity),
  )
  expect(api.save_runner_settings).toHaveBeenCalledOnce()
  const { change } = api.save_runner_settings.mock.calls[0][0]
  expect(
    JSON.parse(change.settings).profiles[game.appId].originalLaunchOptions,
  ).toBe("-current")
  expect(api.save_launch_options).toHaveBeenCalledExactlyOnceWith({
    ...gameIdentity,
    expectedValue: "",
    expectedSettings: change.settings,
    launchOptions: windowsRunner.windowsCommand,
  })
  expect(api.save_launch_options.mock.invocationCallOrder[0]).toBeLessThan(
    api.run_app.mock.invocationCallOrder[0],
  )
  await waitForOptions("-current")
})

test("details Run protects an outside edit after a successful visit", async () => {
  const api = startLauncher("-current")
  await openEditor()
  await waitFor(() => expect(api.save_launch_options).toHaveBeenCalledOnce())
  api.get_live_launch_options.mockResolvedValueOnce("-outside")
  fireEvent.click(button("Run"))
  await screen.findByText(/App launch options changed/)
  expect(api.get_live_launch_options).toHaveBeenCalledTimes(2)
  expect(api.runner_history).toHaveBeenCalledOnce()
  expect(api.save_runner_settings).toHaveBeenCalledOnce()
  expect(api.save_launch_options).toHaveBeenCalledOnce()
  expect(api.run_app).not.toHaveBeenCalled()
  await waitForOptions("-current")
})

test.each(["Run", "close", "Run retry"])(
  "%s drains the Original edit that supersedes automatic Apply and installs the launcher once",
  async (action) => {
    const api = startLauncher("-current", linuxRunner)
    const { pending, resume } = pauseWrite()
    const retry = action === "Run retry"
    if (retry) api.runner_history.mockRejectedValueOnce("Backup unavailable")
    api.runner_history.mockReturnValueOnce(pending)
    await openEditor()
    if (retry) {
      await screen.findByText(/Failed to apply DLO command.*Backup unavailable/)
      fireEvent.click(button("Run"))
    }
    await waitFor(() =>
      expect(api.runner_history).toHaveBeenCalledTimes(retry ? 2 : 1),
    )
    expect(editor().readOnly).toBe(false)
    change("-edited")
    await waitForOptions("-edited")
    if (action === "Run") fireEvent.click(button("Run"))
    if (action === "close") await requestClose()
    expect(api.run_app).not.toHaveBeenCalled()
    expect(api.finish_window_close).not.toHaveBeenCalled()
    await act(async () => resume())
    const finish = action === "close" ? api.finish_window_close : api.run_app
    await waitFor(() => expect(finish).toHaveBeenCalledOnce())
    if (action !== "close") {
      expect(api.get_live_launch_options).toHaveBeenCalledTimes(retry ? 3 : 2)
      expect(api.run_app).toHaveBeenCalledWith(gameIdentity)
    } else expect(api.cancel_window_close).not.toHaveBeenCalled()
    expect(api.save_launch_options.mock.invocationCallOrder[0]).toBeLessThan(
      finish.mock.invocationCallOrder[0],
    )
    const { change: saved } = api.save_runner_settings.mock.lastCall![0]
    expect(
      JSON.parse(saved.settings).profiles[game.appId].originalLaunchOptions,
    ).toBe("-edited")
    expect(api.save_launch_options).toHaveBeenCalledExactlyOnceWith({
      ...gameIdentity,
      expectedValue: "-current",
      expectedSettings: saved.settings,
      launchOptions: "~/.dlo/run %command%",
    })
    await waitForOptions("-edited")
    expect(screen.queryByText("Inactive")).toBeNull()
    expect(screen.queryByText(/Failed to apply DLO command/)).toBeNull()
  },
)

test("a real backup failure still stops Run when an edit supersedes the visit", async () => {
  const api = startLauncher("-current", linuxRunner)
  const { pending, resume } = pauseWrite()
  api.runner_history.mockImplementationOnce(async () => {
    await pending
    throw new Error("Backup unavailable")
  })
  await openEditor()
  await waitFor(() => expect(api.runner_history).toHaveBeenCalledOnce())
  change("-edited")
  await waitForOptions("-edited")
  fireEvent.click(button("Run"))
  await act(async () => resume())
  await screen.findByText(/Failed to apply DLO command.*Backup unavailable/)
  await waitFor(() => expect(api.save_launch_options).toHaveBeenCalledOnce())
  expect(api.run_app).not.toHaveBeenCalled()
})

test("close waits for the automatic backup and checked writes but cancels a joined details Run", async () => {
  const api = startLauncher("-current", linuxRunner)
  const { pending, resume } = pauseWrite()
  api.runner_history.mockReturnValueOnce(pending)
  await openEditor()
  await waitFor(() => expect(api.runner_history).toHaveBeenCalledOnce())
  await selectGroup("Advanced")
  expect(button("Apply").disabled).toBe(true)
  expect(screen.queryByText("Inactive")).toBeNull()
  fireEvent.click(button("Run"))
  await requestClose()
  expect(api.finish_window_close).not.toHaveBeenCalled()
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  await act(async () => resume())
  await waitFor(() => expect(api.finish_window_close).toHaveBeenCalledOnce())
  expect(api.save_runner_settings).toHaveBeenCalledOnce()
  expect(api.save_launch_options).toHaveBeenCalledOnce()
  expect(api.save_launch_options.mock.invocationCallOrder[0]).toBeLessThan(
    api.finish_window_close.mock.invocationCallOrder[0],
  )
  expect(api.run_app).not.toHaveBeenCalled()
})

test("selecting a launch option after a failed visit retries management and details Run waits for the edit", async () => {
  const api = startLauncher("-current", {
    ...windowsRunner,
    settings: JSON.stringify({
      launchOptions: [
        launchOptionFactory({ id: "log", name: "Log", on: "-log" }),
      ],
      profiles: {},
    }),
  })
  api.save_runner_settings.mockRejectedValueOnce("Profile unavailable")
  await openEditor()
  await screen.findByText(/Failed to apply DLO command.*Profile unavailable/)
  expect(screen.getByText("Inactive")).toBeTruthy()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  const { pending, resume } = pauseWrite()
  const save = api.save_runner_settings.getMockImplementation()!
  api.save_runner_settings.mockImplementationOnce(async (args) => {
    await pending
    return save(args)
  })
  fireEvent.click(screen.getByLabelText("Log"))
  await waitFor(() => expect(api.save_runner_settings).toHaveBeenCalledTimes(2))
  const { change } = api.save_runner_settings.mock.calls[1][0]
  expect(JSON.parse(change.settings).profiles[game.appId]).toMatchObject({
    originalLaunchOptions: "-current",
    state: { log: true },
  })
  await act(async () => fireEvent.click(button("Run")))
  expect(api.run_app).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  await act(async () => resume())
  await waitFor(() =>
    expect(api.run_app).toHaveBeenCalledExactlyOnceWith(gameIdentity),
  )
  expect(api.save_launch_options).toHaveBeenCalledExactlyOnceWith({
    ...gameIdentity,
    expectedValue: "-current",
    expectedSettings: change.settings,
    launchOptions: windowsRunner.windowsCommand,
  })
  expect(api.save_launch_options.mock.invocationCallOrder[0]).toBeLessThan(
    api.run_app.mock.invocationCallOrder[0],
  )
  expect(screen.queryByText("Inactive")).toBeNull()
})

test("details Run does not launch on a failed pending Original save or lose the draft", async () => {
  const api = startLauncher("-current")
  await openEditor()
  await waitFor(() => expect(api.save_launch_options).toHaveBeenCalledOnce())
  const { pending, resume } = pauseWrite()
  api.save_runner_settings.mockImplementationOnce(async () => {
    await pending
    throw new Error("Edit refused")
  })
  change("-draft")
  await waitFor(() => expect(api.save_runner_settings).toHaveBeenCalledTimes(2))
  await act(async () => fireEvent.click(button("Run")))
  expect(api.run_app).not.toHaveBeenCalled()
  await act(async () => resume())
  await screen.findByText(/Edit refused/)
  await waitForOptions("-draft")
  expect(api.run_app).not.toHaveBeenCalled()
  expect(api.save_launch_options).toHaveBeenCalledOnce()
  expect(api.save_runner_settings).toHaveBeenCalledTimes(2)
})

test.each([game, shortcut])(
  "Advanced Apply retries a failed automatic backup once on Linux for $name",
  async (target) => {
    localStorage.setItem(
      "dlo.desktop.preferences",
      JSON.stringify({
        autoManageByScope: { steam: true, "steam-non-steam": true },
      }),
    )
    const api = start({
      ...library,
      usesRunner: true,
      ipcConnected: true,
      games: [target],
    })
    api.read_runner.mockResolvedValue({
      home: "/home/test",
      settings: null,
      ready: false,
    })
    api.get_live_launch_options.mockResolvedValue(target.launchOptions)
    api.runner_history.mockRejectedValueOnce("Backup unavailable.")
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Edit launch options for " + target.name,
      }),
    )
    await waitForOptions(target.launchOptions)
    await screen.findByText("Failed to apply DLO command. Backup unavailable.")
    expect(screen.getByText("Inactive")).toBeTruthy()
    expect(button("Apply DLO command").disabled).toBe(false)
    await selectGroup("Advanced")
    expect(button("Revert").disabled).toBe(true)
    expect(api.save_runner_settings).not.toHaveBeenCalled()
    expect(api.save_launch_options).not.toHaveBeenCalled()
    expect(api.runner_history).toHaveBeenCalledOnce()
    const apply = button("Apply")
    expect(apply.disabled).toBe(false)
    fireEvent.click(apply)
    fireEvent.click(apply)
    await screen.findByText("Applied DLO command")
    expect(api.runner_history).toHaveBeenCalledTimes(2)
    expect(api.save_runner_settings).toHaveBeenCalledOnce()
    expect(api.save_launch_options).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        appId: target.appId,
        expectedValue: target.launchOptions,
        launchOptions: "~/.dlo/run %command%",
        ...("shortcutId" in target ? { shortcutId: target.shortcutId } : {}),
      }),
    )
    const change = api.save_runner_settings.mock.calls[0][0].change
    expect(
      JSON.parse(change.settings).profiles[target.appId].originalLaunchOptions,
    ).toBe(target.launchOptions)
    expect(api.runner_history).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: { action: "save", command: target.launchOptions },
      }),
    )
    expect(screen.queryByRole("button", { name: "Apply" })).toBeNull()
    expect(button("Revert").disabled).toBe(true)
  },
)

test.each([game, shortcut])(
  "Inactive applies once to $name without enabling automation",
  async (target) => {
    localStorage.setItem(
      "dlo.desktop.preferences",
      JSON.stringify({
        autoManageByScope: { steam: false, "steam-non-steam": false },
      }),
    )
    const api = startLauncher(target.launchOptions, linuxRunner, target)
    await visit(target, target.launchOptions)
    const action = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Apply DLO command",
    })
    expect(screen.getByText("Inactive")).toBeTruthy()
    fireEvent.click(button("Run"))
    await waitFor(() =>
      expect(api.run_app).toHaveBeenCalledExactlyOnceWith(
        target === game ? { appId: game.appId } : shortcutIdentity,
      ),
    )
    expect(api.runner_history).not.toHaveBeenCalled()
    expect(api.save_runner_settings).not.toHaveBeenCalled()
    expect(api.save_launch_options).not.toHaveBeenCalled()
    let resolve!: () => void
    api.runner_history.mockReturnValueOnce(
      new Promise<void>((done) => {
        resolve = done
      }),
    )
    act(() => action.focus())
    fireEvent.click(action)
    fireEvent.click(action)
    await waitFor(() => expect(action.disabled).toBe(true))
    expect(api.runner_history).toHaveBeenCalledExactlyOnceWith({
      activeUser: library.activeUser,
      appId: target.appId,
      ...("shortcutId" in target ? { shortcutId: target.shortcutId } : {}),
      operation: { action: "save", command: target.launchOptions },
    })
    expect(api.save_launch_options).not.toHaveBeenCalled()
    await act(async () => resolve())
    await screen.findByText("Applied DLO command")
    expect(api.save_launch_options).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        appId: target.appId,
        expectedValue: target.launchOptions,
        launchOptions: "~/.dlo/run %command%",
      }),
    )
    expect(api.save_runner_settings).toHaveBeenCalledOnce()
    expect(screen.queryByText("Inactive")).toBeNull()
    expect(screen.queryByText("Apply DLO command")).toBeNull()
    expect(document.activeElement).toBe(button("Add launch option"))
    await selectGroup("Advanced")
    expect(button("Revert").disabled).toBe(false)
    expect(screen.queryByRole("button", { name: "Apply" })).toBeNull()
  },
)

async function windowsOptOut(field = "", original?: string, enabled = true) {
  localStorage.setItem(
    "dlo.desktop.preferences",
    JSON.stringify({
      autoManageByAccount: { "steam.1234": { steam: enabled } },
    }),
  )
  const api = startLauncher(field, {
    ...windowsRunner,
    settings: JSON.stringify({
      profiles: {
        [game.appId]: {
          state: {},
          disableAutoManageLaunchOptions: true,
          originalLaunchOptions: original,
        },
      },
    }),
  })
  await visit(game, original ?? "")
  await screen.findByText("Inactive")
  await selectGroup("Advanced")
  const toggle = screen.getByLabelText<HTMLInputElement>(
    'Disable "Auto-manage launch options" for this app',
  )
  expect(toggle.checked).toBe(true)
  expect(toggle.disabled).toBe(false)
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  return { api, toggle }
}

test.each([
  { field: "", original: undefined },
  { field: "", original: "" },
  { field: "", original: "--saved" },
  { field: "  LANG=C %command% --old  ", original: "" },
])(
  "Windows Advanced opt-in immediately installs the launcher once for field $field and Original $original",
  async ({ field, original }) => {
    const { api, toggle } = await windowsOptOut(field, original)
    const resume = delaySteam(api)
    fireEvent.click(toggle)
    await waitFor(() => expect(api.save_launch_options).toHaveBeenCalledOnce())
    const { change } = api.save_runner_settings.mock.lastCall![0]
    expect(change).toMatchObject({
      ...gameIdentity,
      expectedValue: field,
      managed: true,
    })
    const profile = JSON.parse(change.settings).profiles[game.appId]
    expect(profile?.disableAutoManageLaunchOptions).not.toBe(true)
    expect(profile?.originalLaunchOptions ?? "").toBe(original || field)
    if (field)
      expect(
        api.save_runner_settings.mock.calls[0][0].change.originals,
      ).toContain(field)
    expect(api.save_launch_options).toHaveBeenCalledExactlyOnceWith({
      ...gameIdentity,
      expectedValue: field,
      expectedSettings: change.settings,
      launchOptions: windowsRunner.windowsCommand,
    })
    expect(toggle.checked).toBe(false)
    await selectGroup("Local")
    expect(screen.queryByText("Inactive")).toBeNull()
    await act(async () => resume())
    await waitForOptions(original || field)
    expect(api.save_launch_options).toHaveBeenCalledOnce()
    expect(api.run_app).not.toHaveBeenCalled()
    expect(screen.queryByText("Inactive")).toBeNull()
    expect(screen.queryByText("Applied DLO command")).toBeNull()
  },
)

test("Windows Advanced opt-in respects the disabled Steam scope", async () => {
  const { api, toggle } = await windowsOptOut("-current", "--saved", false)
  await act(async () => fireEvent.click(toggle))
  expect(toggle.checked).toBe(false)
  expect(api.save_runner_settings).toHaveBeenCalledOnce()
  const { change } = api.save_runner_settings.mock.calls[0][0]
  expect(change.managed).toBe(false)
  const profile = JSON.parse(change.settings).profiles[game.appId]
  expect(profile.disableAutoManageLaunchOptions).not.toBe(true)
  expect(profile.originalLaunchOptions).toBe("--saved")
  await selectGroup("Local")
  await screen.findByText("Inactive")
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test.each(["rejected", "switched back"])(
  "Windows Advanced opt-in never installs the launcher if the pending save is %s",
  async (reason) => {
    const { api, toggle } = await windowsOptOut("", "--saved")
    const { pending, resume } = pauseWrite()
    const save = api.save_runner_settings.getMockImplementation()!
    api.save_runner_settings.mockImplementationOnce(async (args) => {
      await pending
      if (reason === "rejected") throw new Error("Settings refused")
      return save(args)
    })
    fireEvent.click(toggle)
    await waitFor(() => expect(api.save_runner_settings).toHaveBeenCalledOnce())
    expect(toggle.checked).toBe(false)
    expect(toggle.disabled).toBe(false)
    expect(button("Apply").disabled).toBe(true)
    expect(api.save_launch_options).not.toHaveBeenCalled()
    if (reason === "switched back") fireEvent.click(toggle)
    await selectGroup("Local")
    expect(screen.queryByText("Inactive")).toBeNull()
    await act(async () => resume())
    if (reason === "rejected") await screen.findByText(/Settings refused/)
    else {
      expect(api.save_runner_settings).toHaveBeenCalledTimes(2)
      const { change } = api.save_runner_settings.mock.lastCall![0]
      expect(
        JSON.parse(change.settings).profiles[game.appId]
          .disableAutoManageLaunchOptions,
      ).toBe(true)
    }
    await screen.findByText("Inactive")
    await waitForOptions("--saved")
    await selectGroup("Advanced")
    expect(
      screen.getByLabelText<HTMLInputElement>(/Disable "Auto-manage/).checked,
    ).toBe(true)
    expect(button("Apply").disabled).toBe(false)
    expect(api.save_launch_options).not.toHaveBeenCalled()
  },
)

test("Inactive preserves per-app opt-out on backup failure and retry", async () => {
  const api = startLauncher("-current", {
    ...linuxRunner,
    settings: JSON.stringify({
      profiles: {
        100: {
          originalLaunchOptions: "-current",
          disableAutoManageLaunchOptions: true,
        },
      },
    }),
  })
  api.runner_history.mockRejectedValueOnce("Backup unavailable.")
  await openEditor()
  fireEvent.click(button("Run"))
  await waitFor(() =>
    expect(api.run_app).toHaveBeenCalledExactlyOnceWith({ appId: game.appId }),
  )
  expect(api.runner_history).not.toHaveBeenCalled()
  expect(
    screen.getByText(
      "Auto-manage launch options is off and the DLO command is not present in the app's launch options.",
    ),
  ).toBeTruthy()
  const action = button("Apply DLO command")
  act(() => action.focus())
  fireEvent.click(action)
  await screen.findByText("Failed to apply DLO command. Backup unavailable.")
  expectBannerAction("Reload")
  expect(document.activeElement).toBe(action)
  expect(api.save_runner_settings).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  fireEvent.click(action)
  await screen.findByText("Applied DLO command")
  expect(screen.queryByText("Inactive")).toBeNull()
  expect(screen.queryByText("Reload")).toBeNull()
  expect(api.runner_history).toHaveBeenCalledTimes(2)
  expect(api.save_launch_options).toHaveBeenCalledOnce()
  expect(
    JSON.parse(api.save_runner_settings.mock.calls[0][0].change.settings)
      .profiles[100],
  ).toMatchObject({
    originalLaunchOptions: "-current",
    disableAutoManageLaunchOptions: true,
  })
})

const flatpakRestart =
  "Flatpak Steam needs a restart to access ~/.dlo. Fully exit and restart Steam, then retry."

async function openFlatpakEditor(mode: "manual" | "managed" | "failed visit") {
  if (mode === "manual")
    localStorage.setItem(
      "dlo.desktop.preferences",
      JSON.stringify({ autoManageByScope: { steam: false } }),
    )
  const api = start({ ...library, usesRunner: true })
  if (mode === "managed")
    api.get_live_launch_options.mockResolvedValue("~/.dlo/run %command%")
  if (mode === "failed visit")
    api.runner_history.mockRejectedValueOnce("Backup unavailable.")
  api.read_runner.mockResolvedValue({
    home: "/home/test",
    settings:
      mode === "managed"
        ? JSON.stringify({
            profiles: {
              100: { originalLaunchOptions: "-current" },
              201: { originalLaunchOptions: "-other" },
            },
          })
        : null,
    ready: true,
  })
  await openEditor()
  if (mode === "failed visit")
    await screen.findByText("Failed to apply DLO command. Backup unavailable.")
  api.save_runner_settings.mockRejectedValueOnce(flatpakRestart)
  return api
}

test("Flatpak Original retry preserves the draft and repeats the guarded save only once", async () => {
  const api = await openFlatpakEditor("failed visit")
  change("-edit")
  await screen.findByText(
    "Failed to save launch options. " +
      flatpakRestart +
      " Reload discards the unsaved Original.",
  )
  await waitForOptions("-edit")
  expect(api.save_launch_options).not.toHaveBeenCalled()
  const stale = "Launch options changed. Refresh before saving."
  api.save_runner_settings.mockRejectedValueOnce(stale)
  const retry = button("Retry")
  fireEvent.click(retry)
  fireEvent.click(retry)
  await screen.findByText(
    "Failed to save launch options. " +
      stale +
      " Reload discards the unsaved Original.",
  )
  await waitForOptions("-edit")
  expect(api.save_runner_settings).toHaveBeenCalledTimes(2)
  expect(api.save_launch_options).not.toHaveBeenCalled()
  fireEvent.click(button("Retry"))
  await waitFor(() => expect(api.save_launch_options).toHaveBeenCalledTimes(1))
  expect(api.save_runner_settings).toHaveBeenCalledTimes(3)
  const request = api.save_runner_settings.mock.calls[0][0]
  expect(request.change).toMatchObject({
    activeUser: library.activeUser,
    appId: game.appId,
    expectedValue: "-current",
    expectedSettings: null,
    managed: true,
    needsRecipeRunner: false,
  })
  expect(
    JSON.parse(request.change.settings).profiles[game.appId]
      .originalLaunchOptions,
  ).toBe("-edit")
  expect(api.save_runner_settings.mock.calls[1][0]).toEqual(request)
  expect(api.save_runner_settings.mock.calls[2][0]).toEqual(request)
  expect(screen.queryByRole("alert")).toBeNull()
  await waitForOptions("-edit")
})

test("a failed Flatpak draft stays on Back and Reload explicitly discards it", async () => {
  const api = await openFlatpakEditor("managed")
  change("-edit")
  await screen.findByText(/Reload discards/)
  fireEvent.click(button("Back to apps"))
  await screen.findByText(/Could not update launch options/)
  await waitForOptions("-edit")
  fireEvent.click(button("Reload"))
  await waitForOptions("-current")
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
  fireEvent.click(button("Back to apps"))
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Lighthouse",
    }),
  )
  await waitForOptions("-other")
  expect(api.save_runner_settings).toHaveBeenCalledOnce()
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("Flatpak manual Apply reports the native reason and can be retried without an Original draft", async () => {
  const api = await openFlatpakEditor("manual")
  await selectGroup("Advanced")
  fireEvent.click(button("Apply"))
  await screen.findByText("Failed to apply DLO command. " + flatpakRestart)
  expectBannerAction("Reload")
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  fireEvent.click(button("Apply"))
  await screen.findByText("Applied DLO command")
  expect(api.save_launch_options).toHaveBeenCalledOnce()
})

test("backup load failure stays in the dialog and Reload replaces the error with history", async () => {
  const api = start({ ...library, usesRunner: true })
  api.get_live_launch_options.mockResolvedValue("~/.dlo/run %command%")
  api.read_runner.mockResolvedValue({
    home: "/home/test",
    settings: JSON.stringify({
      profiles: { 100: { originalLaunchOptions: "-current" } },
    }),
    ready: true,
  })
  api.runner_history
    .mockRejectedValueOnce(new Error("Permission denied"))
    .mockResolvedValue([
      { id: "a.txt", date: "2026-03-10T12:01:00Z", command: "-old" },
    ])
  await openEditor()
  await selectGroup("Advanced")
  fireEvent.click(button("Backups actions"))
  fireEvent.click(await screen.findByText("Show"))
  const dialog = within(await screen.findByRole("dialog"))
  await dialog.findByText("Failed to load backups. Permission denied")
  expect(dialog.queryByText(/No original launch options backups/)).toBeNull()
  fireEvent.click(dialog.getByRole("button", { name: "Reload" }))
  await dialog.findByDisplayValue("-old")
  expect(screen.queryByText(/Failed to load backups/)).toBeNull()
})

test("restricted dropdown explains disabled fallback and confirms removing all its values", async () => {
  const key = "dlo.desktop.steam.1234"
  const option = {
    name: "Renderer",
    valueId: "render",
    requireExplicitSelection: true,
  }
  localStorage.setItem(
    key,
    JSON.stringify({
      launchOptions: [
        { ...option, id: "low", valueName: "Low", on: "-low" },
        { ...option, id: "high", valueName: "High", on: "-high" },
      ],
    }),
  )
  start()
  await openEditor()
  fireEvent.click(button("Renderer actions"))
  fireEvent.click(await screen.findByText("Edit"))
  const dlg = within(await screen.findByRole("dialog"))
  expect(dlg.getAllByText(/Requires explicit selection/)).toHaveLength(2)
  expect(
    dlg.getByLabelText<HTMLInputElement>("Set Low as fallback value").disabled,
  ).toBe(true)
  fireEvent.click(dlg.getByLabelText("Low value actions"))
  fireEvent.click(await dlg.findByText("Edit"))
  const child = within(
    await screen.findByRole("dialog", { name: "Edit dropdown value" }),
  )
  await expandAdvanced(child)
  expect(
    child.getByText(
      "This preset value requires explicit selection and cannot be a fallback.",
    ),
  ).toBeTruthy()
  fireEvent.click(child.getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1))
  fireEvent.click(dlg.getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  fireEvent.click(button("Renderer actions"))
  fireEvent.click(await screen.findByText("Remove"))
  const review = within(
    await screen.findByRole("dialog", { name: "Remove launch options" }),
  )
  expect(
    review.getByText("Do you want to remove 2 launch options?"),
  ).toBeTruthy()
  fireEvent.click(review.getByText("Confirm"))
  await waitFor(() =>
    expect(JSON.parse(localStorage.getItem(key)!).launchOptions).toHaveLength(
      0,
    ),
  )
}, 15000)
