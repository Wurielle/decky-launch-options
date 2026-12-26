import { ChakraProvider, defaultSystem } from "@chakra-ui/react"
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
import { afterEach, expect, test, vi } from "vitest"
import App from "./app"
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
    <ChakraProvider value={defaultSystem}>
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

afterEach(() => {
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
const editor = () =>
  screen.getByRole<HTMLInputElement>("textbox", {
    name: "Original launch options",
  })
const change = (value: string) =>
  fireEvent.change(editor(), { target: { value } })
const waitForOptions = (value: string) =>
  waitFor(() => expect(editor().value).toBe(value))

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
  fireEvent.change(screen.getByLabelText("Sort apps"), {
    target: { value: "name" },
  })
  expect(cards()[0].textContent).toContain("Lighthouse")
  fireEvent.click(button("List view"))
  expect(button("List view").getAttribute("aria-pressed")).toBe("true")
  fireEvent.keyDown(window, { key: "f", ctrlKey: true })
  const search = screen.getByRole("searchbox")
  expect(document.activeElement).toBe(search)
  fireEvent.change(search, { target: { value: "  SKY " } })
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
  expect(screen.getByText(/Scanning Steam/)).toBeTruthy()
  await screen.findByText("Skylight")
  api.get_library
    .mockRejectedValueOnce("Steam missing.")
    .mockResolvedValueOnce({ ...library, games: [] })
  fireEvent.click(button("Refresh library"))
  await screen.findByText(/Steam missing/)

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
  fireEvent.change(screen.getByLabelText("Mode"), { target: { value: "b" } })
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
  expect(screen.getByLabelText<HTMLSelectElement>("Mode").value).toBe("b")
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
  fireEvent.change(screen.getByLabelText("Sort launch options"), {
    target: { value: "local-alphabetical" },
  })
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

test("remembers the current command disclosure across apps and restarts", async () => {
  const api = start()
  await openEditor()
  const disclosure = () => button("Current launch command")
  expect(disclosure().getAttribute("aria-expanded")).toBe("false")
  fireEvent.click(disclosure())
  expect(screen.getByText("-current")).toBeTruthy()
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
    within(global.getByText(group).closest("li")!).getByRole<HTMLSelectElement>(
      "combobox",
    )
  expect(global.getAllByRole("combobox")).toHaveLength(2)
  expect(picker("local").value).toBe("low")
  expect(picker("group:local").value).toBe("")
  expect(global.getByText("ON: -low")).toBeTruthy()
  fireEvent.change(picker("group:local"), { target: { value: "high" } })
  await waitFor(() => expect(picker("group:local").value).toBe("high"))
  expect(picker("local").value).toBe("")
  expect(global.getByText("ON: -high")).toBeTruthy()
  expect(global.queryByText("ON: -low")).toBeNull()
})
