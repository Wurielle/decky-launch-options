import { ChakraProvider, defaultSystem } from "@chakra-ui/react"
import { emit, TauriEvent } from "@tauri-apps/api/event"
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks"
import { Window as TauriWindow } from "@tauri-apps/api/window"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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
  lastPlayed: 0,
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
    { ...game, appId: 201, name: "Lighthouse", launchOptions: "" },
    { ...game, appId: 302, name: "Runtime", isRedist: true },
  ],
}

function start(snapshot = library, native = false) {
  if (native) {
    vi.stubGlobal("isTauri", true)
    mockWindows("main")
  }
  const commands = {
    "plugin:window|destroy": vi.fn(),
    get_library: vi.fn().mockResolvedValue(snapshot),
    get_live_launch_options: vi.fn().mockResolvedValue("-current"),
    save_launch_options: vi
      .fn()
      .mockResolvedValue({ appId: 100, savedValue: "", message: "Cleared." }),
  }
  mockIPC((command, args) => commands[command as keyof typeof commands](args), {
    shouldMockEvents: true,
  })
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  clearMocks()
})

const requestClose = () =>
  act(async () => emit(TauriEvent.WINDOW_CLOSE_REQUESTED))

const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name })
const editor = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Launch options" })
const change = (value: string) =>
  fireEvent.change(editor(), { target: { value } })
const waitForOptions = (value: string) =>
  waitFor(() => expect(editor().value).toBe(value))

test("filters installed games by name or ID, hides redistributables and shows fresh previews", async () => {
  start()
  await waitForOptions("-current")
  expect(screen.getAllByRole("option")).toHaveLength(2)
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "-current",
  )
  const search = screen.getByRole("searchbox")
  fireEvent.change(search, { target: { value: "  SKY " } })
  expect(screen.getAllByRole("option")).toHaveLength(1)
  fireEvent.change(search, { target: { value: "201" } })
  expect(screen.getByRole("option").textContent).toContain("Lighthouse")
  fireEvent.change(search, { target: { value: "Runtime" } })
  expect(screen.getByText("No games match this search.")).toBeTruthy()
  fireEvent.click(screen.getByText("Show redistributables"))
  expect((await screen.findByRole("option")).textContent).toContain("Runtime")
})

test("clears the draft and saves offline with Ctrl+S using the latest read and account", async () => {
  const api = start()
  await waitForOptions("-current")
  expect(api.get_live_launch_options).toHaveBeenCalledWith({
    appId: 100,
    activeUser: 1234,
  })
  expect(screen.getByText("Offline")).toBeTruthy()
  fireEvent.click(button("Clear"))
  expect(editor().value).toBe("")
  expect(document.activeElement).toBe(editor())
  expect(screen.getByText("Unsaved changes")).toBeTruthy()
  expect(api.save_launch_options).not.toHaveBeenCalled()
  fireEvent.keyDown(window, { key: "s", ctrlKey: true })
  expect(api.save_launch_options).toHaveBeenCalledWith({
    appId: 100,
    activeUser: 1234,
    launchOptions: "",
    expectedValue: "-current",
  })
  await screen.findByText(/Cleared.*Verified/)
  expect(screen.queryByText("Unsaved changes")).toBeNull()
  expect(
    screen.getByRole("option", { selected: true }).textContent,
  ).not.toContain("-current")
  expect(button("Save changes").disabled).toBe(true)
})

test("keeps live drafts on conflicts and failed verification, then updates the preview on success", async () => {
  const api = start({
    ...library,
    ipcConnected: true,
    ipcStatus: "Connected to Steam.",
  })
  await waitForOptions("-current")
  expect(screen.getByText("Live")).toBeTruthy()
  api.save_launch_options
    .mockRejectedValueOnce("Value changed outside this app.")
    .mockResolvedValueOnce({
      appId: 100,
      savedValue: "wrong",
      message: "Saved.",
    })
    .mockResolvedValueOnce({
      appId: 100,
      savedValue: "-new",
      message: "Saved.",
    })
  change("-new")
  fireEvent.keyDown(window, { key: "S", metaKey: true })
  await screen.findByText(/Value changed outside/)
  expect(editor().value).toBe("-new")
  fireEvent.click(button("Save changes"))
  await screen.findByText(/different value/)
  expect(editor().value).toBe("-new")
  fireEvent.click(button("Save changes"))
  await screen.findByText(/Saved.*Verified/)
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "-new",
  )
})

test("explains read-only mode and permits reload without enabling writes", async () => {
  const api = start({
    ...library,
    canWrite: false,
    ipcStatus: "Exit Steam to enable saving.",
  })
  await waitForOptions("-current")
  expect(screen.getByText("Exit Steam to enable saving.")).toBeTruthy()
  expect(editor().readOnly).toBe(true)
  expect(button("Clear").disabled).toBe(true)
  expect(button("Save changes").disabled).toBe(true)
  fireEvent.keyDown(window, { key: "s", ctrlKey: true })
  expect(api.save_launch_options).not.toHaveBeenCalled()
  api.get_live_launch_options.mockResolvedValueOnce("-reloaded")
  fireEvent.click(button("Reload"))
  await waitForOptions("-reloaded")
})

test("protects edits on refresh, reload and selection until the user confirms", async () => {
  const api = start()
  await waitForOptions("-current")
  change("-draft")
  for (const action of ["Refresh library", "Reload"]) {
    fireEvent.click(button(action))
    fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }))
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
    expect(editor().value).toBe("-draft")
  }
  expect(api.get_library).toHaveBeenCalledTimes(1)
  expect(api.get_live_launch_options).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole("option", { name: /Lighthouse/ }))
  fireEvent.click(
    await screen.findByRole("button", { name: "Discard changes" }),
  )
  await waitForOptions("-current")
  expect(api.get_live_launch_options).toHaveBeenLastCalledWith({
    appId: 201,
    activeUser: 1234,
  })
})

test("ignores an earlier read after switching games and editing", async () => {
  const api = start()
  await waitForOptions("-current")
  let finish!: (value: string) => void
  api.get_live_launch_options.mockReturnValueOnce(
    new Promise<string>((resolve) => {
      finish = resolve
    }),
  )
  fireEvent.click(button("Reload"))
  expect(editor().readOnly).toBe(true)
  fireEvent.click(screen.getByRole("option", { name: /Lighthouse/ }))
  await waitFor(() => expect(editor().readOnly).toBe(false))
  change("-draft")
  await act(async () => finish("-stale"))
  expect(editor().value).toBe("-draft")
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "Lighthouse",
  )
})

test("blocks saving after a read error and recovers with a fresh account on refresh", async () => {
  const api = start()
  await waitForOptions("-current")
  api.get_live_launch_options.mockRejectedValueOnce("Account changed.")
  fireEvent.click(button("Reload"))
  await screen.findByText(/Account changed/)
  expect(editor().readOnly).toBe(true)
  api.get_library.mockResolvedValueOnce({ ...library, activeUser: 5678 })
  fireEvent.click(button("Refresh library"))
  await screen.findByText("Account 5678")
  expect(api.get_live_launch_options).toHaveBeenLastCalledWith({
    appId: 100,
    activeUser: 5678,
  })
  await waitFor(() => expect(editor().readOnly).toBe(false))
})

test("reports scan failures, retries and handles an empty library", async () => {
  const api = start()
  expect(screen.getByText(/Scanning Steam/)).toBeTruthy()
  await waitForOptions("-current")
  api.get_library
    .mockRejectedValueOnce("Steam missing.")
    .mockResolvedValueOnce({ ...library, games: [] })
  fireEvent.click(button("Refresh library"))
  await screen.findByText(/Steam missing/)
  expect(editor().readOnly).toBe(true)
  fireEvent.click(button("Refresh library"))
  await screen.findByText("No installed games found")
  expect(screen.queryByRole("textbox")).toBeNull()
})

test("allows browsing without issuing commands for a missing account", async () => {
  const api = start({
    ...library,
    activeUser: 0,
    canWrite: false,
    ipcStatus: "Sign in to Steam first.",
  })
  await screen.findByText("Sign in to Steam first.")
  fireEvent.click(screen.getByRole("option", { name: /Lighthouse/ }))
  await screen.findByRole("heading", { name: "Lighthouse" })
  expect(button("Reload").disabled).toBe(true)
  expect(editor().readOnly).toBe(true)
  expect(api.get_live_launch_options).not.toHaveBeenCalled()
})

test("locks selection, refresh and further saves until verification finishes", async () => {
  const api = start(library, true)
  await waitForOptions("-current")
  let finish!: () => void
  api.save_launch_options.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () =>
        resolve({ appId: 100, savedValue: "-pending", message: "Saved." })
    }),
  )
  change("-pending")
  fireEvent.click(button("Save changes"))
  expect(editor().readOnly).toBe(true)
  expect(button("Refresh library").disabled).toBe(true)
  await requestClose()
  expect(api["plugin:window|destroy"]).not.toHaveBeenCalled()
  fireEvent.keyDown(window, { key: "s", ctrlKey: true })
  fireEvent.click(screen.getByRole("option", { name: /Lighthouse/ }))
  expect(screen.queryByRole("alertdialog")).toBeNull()
  expect(api.save_launch_options).toHaveBeenCalledTimes(1)
  await act(async () => finish())
  await screen.findByText(/Saved.*Verified/)
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "Skylight",
  )
  expect(api["plugin:window|destroy"]).not.toHaveBeenCalled()
  await requestClose()
  expect(api["plugin:window|destroy"]).toHaveBeenCalledExactlyOnceWith({
    label: "main",
  })
})

test("native close keeps a draft until discard and exit is confirmed", async () => {
  const listen = vi.spyOn(TauriWindow.prototype, "onCloseRequested")
  const api = start(library, true)
  await waitForOptions("-current")
  change("-draft")
  await requestClose()
  await requestClose()
  expect(api["plugin:window|destroy"]).not.toHaveBeenCalled()
  fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }))
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
  expect(editor().value).toBe("-draft")
  expect(api["plugin:window|destroy"]).not.toHaveBeenCalled()
  await requestClose()
  fireEvent.click(
    await screen.findByRole("button", { name: "Discard and exit" }),
  )
  expect(api["plugin:window|destroy"]).toHaveBeenCalledExactlyOnceWith({
    label: "main",
  })
  expect(api.save_launch_options).not.toHaveBeenCalled()
  expect(listen).toHaveBeenCalledTimes(1)
})

test("native clean close destroys the window once and unmount removes the listener", async () => {
  const api = start(library, true)
  await waitForOptions("-current")
  await requestClose()
  expect(screen.queryByRole("alertdialog")).toBeNull()
  expect(api["plugin:window|destroy"]).toHaveBeenCalledExactlyOnceWith({
    label: "main",
  })
  cleanup()
  await requestClose()
  expect(api["plugin:window|destroy"]).toHaveBeenCalledTimes(1)
})

test("browser previews use beforeunload without accessing native windows", async () => {
  const listen = vi.spyOn(TauriWindow.prototype, "onCloseRequested")
  start()
  await waitForOptions("-current")
  const leave = () =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true }))
  expect(leave()).toBe(true)
  change("-draft")
  expect(leave()).toBe(false)
  expect(listen).not.toHaveBeenCalled()
})
