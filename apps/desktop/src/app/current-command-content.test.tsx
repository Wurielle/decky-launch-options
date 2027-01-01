import { desktopSystem } from "./theme"
import { ChakraProvider } from "@chakra-ui/react"
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks"
import type { Settings } from "launch-options-core/shared"
import { normalizeSettings } from "launch-options-core/utils"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { CurrentCommandContent } from "./current-command-content"

const view = (source: Settings | string, appId = "100") => (
  <ChakraProvider value={desktopSystem}>
    <CurrentCommandContent
      appId={appId}
      source={source}
      className="commandText"
    />
  </ChakraProvider>
)
const preview = () =>
  screen.getByRole("region", { name: "Launch command preview" })
const field = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Launch command preview",
  })
const copy = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Copy to clipboard" })
const radio = (name: string) =>
  screen.getByRole<HTMLInputElement>("radio", { name })

async function select(mode: "Inline" | "Pretty") {
  fireEvent.click(radio(mode))
  await waitFor(() =>
    expect(
      (mode === "Pretty" ? preview() : field())
        .closest(".commandText")
        ?.getAttribute("data-mode"),
    ).toBe(mode.toLowerCase()),
  )
}

const resizes = new WeakMap<Element, () => void>()
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private resize: () => void) {}
      observe(node: Element) {
        resizes.set(node, this.resize)
      }
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  clearMocks()
  Reflect.deleteProperty(navigator, "clipboard")
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

test("shows the spinner throughout the debounce and immediately replaces it with a fast result", async () => {
  vi.useFakeTimers()
  const invoke = vi.fn().mockResolvedValue("%command% -new")
  mockIPC(invoke)
  const { rerender } = render(view("-manual"))
  expect(screen.queryByRole("status")).toBeNull()
  expect(within(preview()).getByText("-manual")).toBeTruthy()
  rerender(view(normalizeSettings({})))
  const spinner = screen.getByRole("status", {
    name: "Preparing launch command",
  })
  expect(getComputedStyle(spinner.parentElement!).animationDelay).toMatch(
    /^$|^0s$/,
  )
  expect(getComputedStyle(spinner.parentElement!).opacity).not.toBe("0")
  expect(screen.queryByLabelText("Launch command preview")).toBeNull()
  await act(async () => vi.advanceTimersByTimeAsync(149))
  expect(invoke).not.toHaveBeenCalled()
  expect(screen.getByRole("status")).toBe(spinner)
  await act(async () => vi.advanceTimersByTimeAsync(1))
  expect(invoke).toHaveBeenCalledOnce()
  expect(screen.queryByRole("status")).toBeNull()
  expect(within(preview()).getByText("-new")).toBeTruthy()
})

test("coalesces drafts and never lets previous edits or profiles restore stale output or Copy", async () => {
  vi.useFakeTimers()
  localStorage.setItem("dlo.desktop.currentCommandMode", "inline")
  const draft = (originalLaunchOptions: string) =>
    normalizeSettings({
      profiles: {
        100: { originalLaunchOptions, state: {} },
        201: { originalLaunchOptions: "-other", state: {} },
      },
    })
  const requests: ((value: string) => void)[] = []
  const invoke = vi.fn(
    () => new Promise<string>((resolve) => requests.push(resolve)),
  )
  mockIPC(invoke)
  const tick = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
  const pending = () => {
    const spinner = screen.getByRole("status", {
      name: "Preparing launch command",
    })
    expect(spinner.textContent).toBe("")
    expect(screen.queryByText("Loading...")).toBeNull()
    expect(screen.queryByLabelText("Launch command preview")).toBeNull()
    expect(screen.queryByLabelText("Copy to clipboard")).toBeNull()
    return spinner
  }
  const { rerender, unmount } = render(view(draft("-one")))
  const spinner = pending()
  const content = spinner.closest<HTMLElement>(".commandText")!
  expect(content.style.height).toBe("")
  vi.spyOn(content, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 600, 84),
  )
  rerender(view(draft("-two")))
  rerender(view(draft("-three")))
  expect(pending()).toBe(spinner)
  expect(invoke).not.toHaveBeenCalled()
  await tick()
  expect(invoke).toHaveBeenCalledExactlyOnceWith("preview_command", {
    appId: 100,
    settings: expect.objectContaining({
      profiles: { 100: { state: {}, originalLaunchOptions: "-three" } },
    }),
  })
  await act(async () => requests[0]("%command% -three"))
  expect(field().value).toBe("%command% -three")
  expect(copy().disabled).toBe(false)
  rerender(view(draft("-four")))
  pending()
  expect(content.style.height).toBe("84px")
  await tick()
  const latest = draft("-five")
  rerender(view(latest))
  expect(content.style.height).toBe("84px")
  await tick()
  await act(async () => requests[2]("%command% -five"))
  await act(async () => requests[1]("-stale"))
  expect(field().value).toBe("%command% -five")
  expect(content.style.height).toBe("")
  rerender(view(latest, "201"))
  pending()
  expect(content.style.height).toBe("")
  await tick()
  expect(invoke).toHaveBeenLastCalledWith("preview_command", {
    appId: 201,
    settings: expect.objectContaining({
      profiles: { 201: { state: {}, originalLaunchOptions: "-other" } },
    }),
  })
  rerender(view("-manual"))
  await act(async () => requests[3]("-stale"))
  expect(field().value).toBe("-manual")
  rerender(view(latest))
  unmount()
  await tick()
  expect(invoke).toHaveBeenCalledTimes(4)
})

test("holds the last measured height only during edits and Retry, then lets the new command size itself", async () => {
  const long = "%command% " + "-test ".repeat(100)
  const invoke = vi
    .fn()
    .mockRejectedValueOnce("failed")
    .mockResolvedValueOnce(long)
  mockIPC(invoke)
  const { rerender } = render(view("%command%"))
  const controls = screen.getByRole("radiogroup", {
    name: "Launch command view",
  })
  const content = controls.parentElement!
  const size = vi.spyOn(content, "getBoundingClientRect")
  expect(content.style.height).toBe("")
  size.mockReturnValue(new DOMRect(0, 0, 600, 76.5))
  resizes.get(content)!()
  rerender(view(normalizeSettings({})))
  const pending = (height: string) => {
    expect(content.style.height).toBe(height)
    expect(content.firstElementChild).toBe(controls)
    expect(
      screen.getByRole("status", { name: "Preparing launch command" }),
    ).toBeTruthy()
    expect(screen.queryByLabelText("Launch command preview")).toBeNull()
    expect(screen.queryByLabelText("Copy to clipboard")).toBeNull()
  }
  pending("76.5px")
  size.mockReturnValue(new DOMRect(0, 0, 600, 94))
  fireEvent.click(radio("Inline"))
  const retry = await screen.findByRole("button", { name: "Retry" })
  expect(content.style.height).toBe("")
  expect(radio("Inline").checked).toBe(true)
  expect(screen.queryByLabelText("Launch command preview")).toBeNull()
  expect(screen.queryByLabelText("Copy to clipboard")).toBeNull()
  fireEvent.click(retry)
  pending("94px")
  await waitFor(() => expect(field().value).toBe(long))
  expect(content.style.height).toBe("")
  expect(field().rows).toBe(2)
  expect(getComputedStyle(field()).overflowY).toBe("auto")
  expect(copy().disabled).toBe(false)
  await select("Pretty")
  expect(content.style.height).toBe("")
  expect(getComputedStyle(preview()).overflowY).toBe("auto")
  rerender(view("%command%"))
  expect(content.style.height).toBe("")
  expect(within(preview()).getAllByRole("listitem")).toHaveLength(1)
  expect(invoke).toHaveBeenCalledTimes(2)
})

test("switches between the exact preview and ordered, individually readable tokens", async () => {
  const command = '  HUD="a b"  mangohud %command%\t-dir "C:\\App Data" ""  '
  const { rerender } = render(view(command))
  const controls = screen.getByRole("radiogroup", {
    name: "Launch command view",
  })
  expect(preview().contains(controls)).toBe(false)
  expect(preview().tabIndex).toBe(0)
  expect(within(controls).getAllByRole("radio")).toEqual([
    radio("Pretty"),
    radio("Inline"),
  ])
  expect(radio("Pretty").checked).toBe(true)
  expect(radio("Inline").name).toBe(radio("Pretty").name)
  expect(
    within(preview())
      .getAllByRole("listitem")
      .map((row) => Array.from(row.children, (element) => element.textContent)),
  ).toEqual([
    ["env", 'HUD="a b"'],
    ["command", "mangohud"],
    ["Default", "%command%"],
    ["argument", "-dir"],
    ["argument", '"C:\\App Data"'],
    ["argument", '""'],
  ])
  await select("Inline")
  expect(field().value).toBe(command)
  await select("Pretty")
  rerender(view("-new"))
  expect(within(preview()).getByText("-new")).toBeTruthy()
  expect(within(preview()).queryByText("mangohud")).toBeNull()
})

test("emphasizes only the standalone Steam placeholder in Pretty", () => {
  render(view('HUD=%command% gamemoderun mangohud %command% "%command%"'))
  const rows = within(preview()).getAllByRole("listitem")
  expect(rows.map((row) => row.firstElementChild?.textContent)).toEqual([
    "env",
    "command",
    "command",
    "Default",
    "argument",
  ])
  expect(rows.map((row) => row.querySelector("strong")?.textContent)).toEqual([
    undefined,
    undefined,
    undefined,
    "%command%",
    undefined,
  ])
})

test.each(["", " \t\r\n "])(
  "shows and copies the default command for a blank preview %j",
  async (command) => {
    const write = setupClipboard()
    render(view(command))
    const row = within(preview()).getByRole("listitem")
    expect(within(row).getByText("Default").dataset.kind).toBe("default")
    expect(row.querySelector("strong")?.textContent).toBe("%command%")
    await select("Inline")
    expect(field().value).toBe("%command%")
    expect(copy().disabled).toBe(false)
    fireEvent.click(copy())
    await screen.findByText("Copied to clipboard")
    expect(write).toHaveBeenCalledExactlyOnceWith("%command%")
    await select("Pretty")
    expect(within(preview()).getByText("%command%")).toBeTruthy()
  },
)

test("remembers only the desktop mode across mounts", async () => {
  localStorage.setItem("dlo.desktop.currentCommandExpanded", "true")
  localStorage.setItem("dlo.desktop.currentCommandMode", "unknown")
  const { unmount } = render(view("-first"))
  expect(radio("Pretty").checked).toBe(true)
  await select("Inline")
  expect(localStorage.getItem("dlo.desktop.currentCommandMode")).toBe("inline")
  expect(field().value).toBe("-first")
  unmount()
  render(view("%command% -new"))
  expect(radio("Inline").checked).toBe(true)
  expect(field().value).toBe("%command% -new")
  await select("Pretty")
  expect(localStorage.getItem("dlo.desktop.currentCommandMode")).toBe("pretty")
  expect(within(preview()).getAllByRole("listitem")).toHaveLength(2)
  expect(localStorage.getItem("dlo.desktop.currentCommandExpanded")).toBe(
    "true",
  )
  expect(localStorage.length).toBe(2)
})

test.each(["pretty", "organized"])(
  "opens a saved %s view as Pretty",
  (mode) => {
    localStorage.setItem("dlo.desktop.currentCommandMode", mode)
    render(view("%command%"))
    expect(radio("Pretty").checked).toBe(true)
  },
)

test("can switch modes without storage and renders text literally", async () => {
  const unavailable = () => {
    throw new Error("storage unavailable")
  }
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(unavailable)
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(unavailable)
  const command = '%command% "<b>$HOME</b>"'
  render(view(command))
  expect(radio("Pretty").checked).toBe(true)
  expect(within(preview()).getByText('"<b>$HOME</b>"')).toBeTruthy()
  await select("Inline")
  expect(field().value).toBe(command)
})

function setupClipboard() {
  const writeText = vi
    .fn<(value: string) => Promise<void>>()
    .mockResolvedValue(undefined)
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  })
  return writeText
}

test("copies the exact raw preview even with a partial selection and resets feedback on updates", async () => {
  const write = setupClipboard()
  const command = '  HUD="a b"\t%command%  \r\n-dir "C:\\App Data"  \n'
  const { rerender } = render(view(command))
  expect(screen.queryByRole("button", { name: "Copy to clipboard" })).toBeNull()
  await select("Inline")
  expect(field().readOnly).toBe(true)
  expect(field().disabled).toBe(false)
  expect(copy().hasAttribute("title")).toBe(false)
  field().setSelectionRange(3, 8)
  fireEvent.click(copy())
  await screen.findByText("Copied to clipboard")
  expect(write).toHaveBeenCalledExactlyOnceWith(command)
  rerender(view("-new"))
  expect(field().value).toBe("-new")
  expect(screen.queryByRole("status")).toBeNull()
  fireEvent.click(copy())
  await screen.findByText("Copied to clipboard")
  expect(write).toHaveBeenLastCalledWith("-new")
  rerender(view(""))
  expect(field().value).toBe("%command%")
  fireEvent.click(copy())
  await screen.findByText("Copied to clipboard")
  expect(write).toHaveBeenLastCalledWith("%command%")
})

test("replaces the clipboard toast on each attempt and leaves the copy control unchanged", async () => {
  const write = setupClipboard()
  localStorage.setItem("dlo.desktop.currentCommandMode", "inline")
  const { container } = render(view("-test"))
  const trigger = copy()
  const icon = trigger.querySelector("svg")!
  trigger.focus()
  fireEvent.click(trigger)
  const toast = await screen.findByRole("status")
  expect(toast.textContent).toBe("Copied to clipboard")
  expect(getComputedStyle(toast).position).toBe("fixed")
  expect(container.textContent).not.toContain("Copied")
  fireEvent.click(trigger)
  await waitFor(() => expect(toast.isConnected).toBe(false))
  expect((await screen.findByRole("status")).textContent).toBe(
    "Copied to clipboard",
  )
  expect(document.activeElement).toBe(trigger)
  expect(copy().querySelector("svg")).toBe(icon)
  write.mockRejectedValueOnce(new Error("denied"))
  fireEvent.click(trigger)
  await screen.findByRole("alert")
  expect(screen.queryByRole("status")).toBeNull()
  expect(copy().querySelector("svg")).toBe(icon)
})

test("announces repeated clipboard failures in one toast and selects the manual fallback", async () => {
  const write = setupClipboard()
  write
    .mockRejectedValueOnce(new Error("denied"))
    .mockRejectedValueOnce(new Error("denied"))
  localStorage.setItem("dlo.desktop.currentCommandMode", "inline")
  const { container } = render(view("-test"))
  fireEvent.click(copy())
  const toast = await screen.findByRole("alert")
  expect(toast.textContent).toBe("Copy failed. Use Ctrl+C.")
  expect(getComputedStyle(toast).position).toBe("fixed")
  expect(container.textContent).not.toContain("Copy failed")
  expect(document.activeElement).toBe(field())
  expect(field().selectionStart).toBe(0)
  expect(field().selectionEnd).toBe(5)
  fireEvent.click(copy())
  await waitFor(() => expect(toast.isConnected).toBe(false))
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Copy failed. Use Ctrl+C.",
  )
  fireEvent.click(copy())
  await screen.findByText("Copied to clipboard")
  expect(screen.queryByRole("alert")).toBeNull()
  expect(write).toHaveBeenCalledTimes(3)
})

test("ignores clipboard results for an outdated preview", async () => {
  const write = setupClipboard()
  let done!: () => void
  write.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      done = resolve
    }),
  )
  localStorage.setItem("dlo.desktop.currentCommandMode", "inline")
  const { rerender } = render(view("-first"))
  fireEvent.click(copy())
  rerender(view("-second"))
  await act(async () => done())
  expect(screen.queryByRole("status")).toBeNull()
  expect(field().value).toBe("-second")
})
