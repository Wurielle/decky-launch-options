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
import { optionCounts } from "./desktop-core"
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
  ipcStatus: "Steam is closed.",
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

function start(snapshot = library, native = false) {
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
  const commands = {
    run_app: vi.fn().mockResolvedValue(undefined),
    open_app_folder: vi.fn().mockResolvedValue(undefined),
    "plugin:window|destroy": vi.fn(),
    get_library: vi.fn().mockResolvedValue(snapshot),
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
})

afterEach(() => {
  Reflect.deleteProperty(HTMLElement.prototype, "scrollTo")
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  clearMocks()
})

const requestClose = () =>
  act(async () => emit(TauriEvent.WINDOW_CLOSE_REQUESTED))

const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name })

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
  expect(screen.getByText("No apps match this search.")).toBeTruthy()
  fireEvent.click(button("Apps"))
  fireEvent.click(button("Refresh library"))
  await waitFor(() => expect(button("Refresh library").disabled).toBe(false))
  expect(api.get_library).toHaveBeenCalledTimes(2)
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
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

test("keeps a compensated hover ring gutter around grid and list cards in both libraries", async () => {
  start()
  await screen.findByText("Skylight")
  for (const store of ["Apps", "Steam"]) {
    fireEvent.click(
      screen.getByRole("button", { name: new RegExp("^" + store) }),
    )
    for (const layout of ["Grid view", "List view"]) {
      fireEvent.click(button(layout))
      const results = screen.getAllByRole("article")[0].parentElement!
      const styles = getComputedStyle(results)
      expect(styles.overflowY).toBe("auto")
      expect(styles.padding).toBe("1px")
      expect(styles.margin).toBe("-1px")
    }
  }
})

test("shows Steam status and can include redistributables in the library", async () => {
  start()
  await screen.findByText("Skylight")
  fireEvent.click(screen.getByText("Settings"))
  await screen.findByText("Steam is closed.")
  fireEvent.click(screen.getByText("Show redistributables"))
  fireEvent.click(button("Done"))
  await screen.findByText("Runtime")
})

test("runs only the chosen app and reports a failed Steam handoff", async () => {
  const api = start()
  await screen.findByText("Skylight")
  api.run_app.mockRejectedValueOnce("No handler.")
  fireEvent.click(button("Run Lighthouse"))
  expect(api.run_app).toHaveBeenCalledExactlyOnceWith({ appId: 201 })
  await screen.findByText(/Could not run Lighthouse.*No handler/)
  fireEvent.click(button("Dismiss error"))
  expect(screen.queryByRole("alert")).toBeNull()
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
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
    screen.getByLabelText<HTMLInputElement>("Search launch options").value,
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
  fireEvent.click(folder)
  await screen.findByText(
    /Could not open the folder for Skylight.*Folder missing/,
  )
  fireEvent.click(folder)
  await waitFor(() => expect(folder.disabled).toBe(false))
  expect(screen.queryByText(/Folder missing/)).toBeNull()
  expect(api.open_app_folder).toHaveBeenCalledTimes(2)
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("the sidebar shortcut opens the most recent app even when cover art is missing", async () => {
  const api = start()
  await screen.findByText("Skylight")
  const card = screen.getAllByRole("article")[0]
  fireEvent.error(card.querySelector("img")!)
  expect(card.querySelector("img")).toBeNull()
  expect(button("Edit launch options for Skylight").textContent).toBe("1")
  fireEvent.click(button("Launch options"))
  await waitForOptions("-current")
  expect(api.get_live_launch_options).toHaveBeenCalledExactlyOnceWith({
    appId: 100,
    activeUser: 1234,
  })
})

test("keeps navigation mounted during page loads and ignores a cancelled app read", async () => {
  const api = start()
  const sidebar = screen.getByRole("complementary")
  const main = screen.getByRole("main")
  const loading = () => {
    expect(screen.getByRole("complementary")).toBe(sidebar)
    expect(main.getAttribute("aria-busy")).toBe("true")
    expect(within(main).getByRole("status", { name: "Loading" })).toBeTruthy()
    expect(main.textContent).toBe("")
    expect(button("Apps").disabled).toBe(false)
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
  fireEvent.click(button("Apps"))
  await screen.findByText("All apps")
  fireEvent.click(button("Edit launch options for Lighthouse"))
  await waitForOptions("-current")
  await act(async () => finish("-stale"))
  expect(editor().value).toBe("-current")
  expect(screen.getByRole("heading", { name: "Lighthouse" })).toBeTruthy()
  expect(main.getAttribute("aria-busy")).toBe("false")
  expect(screen.getByRole("complementary")).toBe(sidebar)
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("focus refreshes the filtered library once and preserves the view", async () => {
  const api = start()
  await screen.findByText("Skylight")
  fireEvent.click(button("List view"))
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Sky" } })
  let finish!: (value: LibrarySnapshot) => void
  api.get_library.mockReturnValueOnce(
    new Promise<LibrarySnapshot>((resolve) => {
      finish = resolve
    }),
  )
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
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
})

test("keeps both backdrops while new art loads and ignores a late image after navigation", async () => {
  start()
  await screen.findByText("Lighthouse")
  const layers = () =>
    Array.from(
      document.querySelectorAll<HTMLImageElement>(
        "aside img, main img:not(article img)",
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

test("native clean close destroys the window once and unmount removes the listener", async () => {
  const api = start(library, true)
  await openEditor()
  await requestClose()
  expect(screen.queryByRole("alertdialog")).toBeNull()
  expect(api["plugin:window|destroy"]).toHaveBeenCalledExactlyOnceWith({
    label: "main",
  })
  cleanup()
  await requestClose()
  expect(api["plugin:window|destroy"]).toHaveBeenCalledTimes(1)
})

test("reports scan failures, retries and handles an empty library", async () => {
  const api = start()
  await screen.findByText("Skylight")
  api.get_library
    .mockRejectedValueOnce("Steam missing.")
    .mockResolvedValueOnce({ ...library, games: [] })
  fireEvent.click(button("Refresh library"))
  expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy()
  await screen.findByText(/Steam missing/)
  expect(document.activeElement).toBe(button("Refresh library"))

  fireEvent.click(button("Refresh library"))
  await screen.findByText("No installed apps found")
})

test("allows browsing without issuing commands for a missing account", async () => {
  const api = start({
    ...library,
    activeUser: 0,
    canWrite: false,
    ipcStatus: "Sign in to Steam first.",
  })
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Skylight",
    }),
  )
  await screen.findByText("Sign in to Steam first.")

  expect(editor().readOnly).toBe(true)
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
  expect(api.save_launch_options).not.toHaveBeenCalled()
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
  await screen.findByText("All apps")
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

const groupCount = (name: string) =>
  screen.getByTitle(name).lastElementChild?.textContent

test("places Active above Local but opens each app on Local", async () => {
  const api = start()
  await openEditor()
  const active = screen.getByTitle("Active")
  const local = screen.getByTitle("Local")
  expect(active.parentElement?.nextElementSibling).toBe(local.parentElement)
  expect(active.getAttribute("aria-pressed")).toBe("false")
  expect(local.getAttribute("aria-pressed")).toBe("true")
  expect(groupCount("Active")).toBe("1")
  fireEvent.click(active)
  expect(scopeHeadings()).toEqual(["Local"])
  expect(editor().value).toBe("-current")
  fireEvent.click(button("Back to apps"))
  await screen.findByText("All apps")
  await openEditor()
  expect(screen.getByTitle("Local").getAttribute("aria-pressed")).toBe("true")
  expect(api.save_launch_options).not.toHaveBeenCalled()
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
  expect(picker.closest("li")?.textContent).toContain("Graphics")
  expect(screen.queryByLabelText("Video")).toBeNull()
  expect(screen.getByLabelText<HTMLInputElement>("Windowed").checked).toBe(
    false,
  )
  const logs = section("Global").getAllByLabelText("Log")
  expect(logs).toHaveLength(2)
  expect(logs[1].closest("li")?.textContent).toContain("Tools")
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
  const [active, named] = screen.getAllByTitle("Active")
  expect(
    named.parentElement?.contains(button("Group actions for Active")),
  ).toBe(true)
  fireEvent.click(named)
  await screen.findByLabelText("Debug")
  fireEvent.click(active)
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
  fireEvent.click(edit.getByText("Done"))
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
  openInlineCommand()
  expect(inlinePreview().value).toBe("-current -windowed -shared -fast -auto")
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
  fireEvent.click(screen.getByTitle("Local"))
  await waitForOptions("-current")
  searchOptions("Video")
  const searchPicker = section("Local").getByRole("combobox")
  fireEvent.click(section("Local").getByText("Graphics"))
  await openListbox()
  expect(searchPicker.getAttribute("aria-expanded")).toBe("true")
  expect(searchPicker.textContent).toBe("Low")
  fireEvent.click(searchPicker)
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
        launchOptionFactory({ name: "Log", on: "-log" }),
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
  openInlineCommand()
  const preview = inlinePreview()
  const log = screen.getByLabelText<HTMLInputElement>("Log")
  log.focus()
  fireEvent.click(log)
  await waitFor(() => expect(api.save_launch_options).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(preview.value).toBe("-current -log"))
  expect(screen.queryByRole("status", { name: "Loading" })).toBeNull()
  expect(log.checked).toBe(true)
  expect(log.closest("[data-checked]")).toBeTruthy()
  expect(screen.getByTitle("Local").textContent).toBe("Local2")
  expect(screen.getAllByRole("listitem")[0].contains(log)).toBe(true)
  expect(document.activeElement).toBe(log)
  fireEvent.click(log)
  await waitFor(() => expect(preview.value).toBe("-current"))
  expect(log.checked).toBe(false)
  expect(log.closest("[data-checked]")).toBeNull()
  expect(screen.getByTitle("Local").textContent).toBe("Local1")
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
  fireEvent.click(button("Done"))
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
    fireEvent.change(input, { target: { value } })
    await waitFor(() => expect(input.value).toBe(value))
  }
  await type("Name", "Skip intro")
  await type("On command", "-novid")
  fireEvent.click(modal.getByText("Advanced"))
  await modal.findByText("Group")
  await type("Group", "Startup")
  fireEvent.click(modal.getByRole("button", { name: "Add launch option" }))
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
  fireEvent.click(await screen.findByText(/Disable "Auto-manage/))
  await screen.findByRole("button", { name: "Revert" })
  fireEvent.click(screen.getByText("Local"))
  await screen.findByText(/is disabled for this app/)
  change("-inactive")
  await waitForOptions("-inactive")
  fireEvent.click(button("Back to apps"))
  await screen.findByText("All apps")
  expect(api.save_launch_options).not.toHaveBeenCalled()
  fireEvent.click(button("Edit launch options for Skylight"))
  await waitForOptions("-inactive")
  await screen.findByText(/is disabled for this app/)
})

test("reloads after a Steam conflict without overwriting an outside edit", async () => {
  const api = start()
  api.save_launch_options.mockRejectedValueOnce("Changed in Steam")
  await openEditor()
  change("-changed")
  await screen.findByText(/Changed in Steam/, {}, { timeout: 2500 })
  api.get_live_launch_options.mockResolvedValue("-outside")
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
  expect(api["plugin:window|destroy"]).not.toHaveBeenCalled()
  await act(async () => finish())
  await waitFor(() =>
    expect(api["plugin:window|destroy"]).toHaveBeenCalledTimes(1),
  )
})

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
  fireEvent.click(button("Done"))
  await waitFor(() => expect(names()).toEqual(["Alpha", "Tools", "Tools FPS"]))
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
  await modal.findByText("-current")
  expect(modal.queryByText("-start")).toBeNull()
  fireEvent.click(modal.getByText("Restore"))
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
  await screen.findByText(/Steam returned a different value/)
  expect(api.run_app).not.toHaveBeenCalled()
  fireEvent.click(button("Reload"))
  await waitForOptions("-current")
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
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Lighthouse",
    }),
  )
  await waitForOptions("")
  openInlineCommand()
  const command = () => inlinePreview().value
  expect(command()).toBe("HUD=1 %command% -low")
  fireEvent.click(button("Back to apps"))
  await openEditor()
  expect(command()).toBe("HUD=1 %command% -current -low")
  expect(localStorage.getItem(key)).toBe(saved)
  expect(api.save_launch_options).not.toHaveBeenCalled()
  await selectGroup("Advanced")
  expect(screen.getByText("Current: -current")).toBeTruthy()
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
  await openEditor()
  openInlineCommand()
  expect(inlinePreview().value).toBe("-current -skip")
  fireEvent.click(button("Back to apps"))
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit launch options for Lighthouse",
    }),
  )
  await waitForOptions("-draft")
  expect(inlinePreview().value).toBe("-live")
  expect(localStorage.getItem(key)).toBe(saved)
  expect(api.save_launch_options).not.toHaveBeenCalled()
})

test("shows the find shortcut only on the empty main search and respects dialogs", async () => {
  start()
  await openEditor()
  const search = screen.getByLabelText("Search launch options")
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

test("scrolls the full details surface with a capped options stack and an anchored command", async () => {
  localStorage.setItem(
    "dlo.desktop.steam.1234",
    JSON.stringify({
      launchOptions: [launchOptionFactory({ name: "Overlay" })],
    }),
  )
  start()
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
  await openEditor()
  const disclosure = button("Current launch command")
  const panel = disclosure.parentElement!
  const page = panel.previousElementSibling as HTMLElement
  const stack = page.firstElementChild!
  const surface = getComputedStyle(page)
  expect(surface.position).toBe("absolute")
  expect(surface.inset).toMatch(/^0(px)?$/)
  expect(surface.overflowY).toBe("auto")
  expect(getComputedStyle(stack).maxWidth).toBe("720px")
  const search = screen.getByLabelText("Search launch options")
  expect(stack.contains(search)).toBe(true)
  expect(stack.contains(screen.getByLabelText("Overlay"))).toBe(true)
  expect(page.contains(button("Run"))).toBe(false)
  search.focus()
  search.scrollIntoView = vi.fn()
  fireEvent.keyDown(window, { key: "f", ctrlKey: true })
  expect(search.scrollIntoView).toHaveBeenCalledWith({ block: "start" })
  const size = vi.spyOn(panel, "getBoundingClientRect")
  function resize(height: number) {
    size.mockReturnValue(new DOMRect(0, 0, 660, height))
    observers.get(panel)!()
    expect(page.style.getPropertyValue("--command-height")).toBe(height + "px")
  }
  resize(42)
  Object.defineProperties(page, {
    clientHeight: { value: 500 },
    scrollHeight: { value: 800, configurable: true },
  })
  page.scrollTop = 300
  fireEvent.scroll(page)
  fireEvent.click(disclosure)
  const mode = (name: string) =>
    screen.getByRole<HTMLInputElement>("radio", { name })
  expect(mode("Pretty").checked).toBe(true)
  Object.defineProperty(page, "scrollHeight", { value: 973 })
  resize(214.8)
  expect(page.scrollTop).toBe(473)
  fireEvent.click(mode("Inline"))
  await waitFor(() => expect(mode("Inline").checked).toBe(true))
  Object.defineProperty(page, "scrollHeight", { value: 896 })
  resize(138)
  expect(page.scrollTop).toBe(396)
  await selectGroup("Advanced")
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
  expect(inlinePreview().value).toBe("-current")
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
  fireEvent.change(screen.getByLabelText("Search launch options"), {
    target: { value: "Temperature" },
  })
  expect(row("Temperature").parentElement?.closest("li")).toBeNull()
  expect(screen.getAllByRole("listitem")).toHaveLength(1)
})

async function selectGroup(name: string) {
  const tab = screen.getByText(name).closest("button")!
  fireEvent.click(tab)
  await waitFor(() => expect(tab.getAttribute("aria-pressed")).toBe("true"))
  return tab
}
const searchOptions = (value: string) =>
  fireEvent.change(screen.getByLabelText("Search launch options"), {
    target: { value },
  })
const scopeHeadings = () =>
  screen
    .queryAllByRole("heading", { name: /^(Global|Local)$/ })
    .map((heading) => heading.textContent)
const section = (name: string) =>
  within(screen.getByRole("heading", { name }).closest("section")!)

async function openGroupedEditor(snapshot = library) {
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
  start(snapshot)
  await openEditor()
}

test("places group actions beside named tabs and edits the clicked group during search", async () => {
  await openGroupedEditor()
  for (const name of ["Active", "Local", "Global"]) {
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
  fireEvent.click(actions)
  fireEvent.click(await screen.findByText("Edit"))
  const input = await screen.findByLabelText<HTMLInputElement>("Group")
  expect(input.value).toBe("local")
  expect(selected.getAttribute("aria-pressed")).toBe("true")
  expect(target.getAttribute("aria-pressed")).toBe("false")
  expect(
    screen.getByLabelText<HTMLInputElement>("Search launch options").value,
  ).toBe("FPS")
  fireEvent.change(input, { target: { value: "Display" } })
  fireEvent.click(button("Save"))
  await screen.findByText('Move all launch options from "local" to "Display"?')
  fireEvent.click(button("Save"))
  await screen.findByLabelText("Group actions for Display")
  expect(screen.queryByLabelText("Group actions for local")).toBeNull()
  expect(screen.getByLabelText("Group actions for Graphics")).toBeTruthy()
  expect(screen.getByText("VSync")).toBeTruthy()
})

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
