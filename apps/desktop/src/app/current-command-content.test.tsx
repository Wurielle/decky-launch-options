import { ChakraProvider, defaultSystem } from "@chakra-ui/react"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import { CurrentCommandContent } from "./current-command-content"

const view = (command: string) => (
  <ChakraProvider value={defaultSystem}>
    <CurrentCommandContent command={command} className="commandText" />
  </ChakraProvider>
)
const preview = () =>
  screen.getByRole("region", { name: "Launch command preview" })
const radio = (name: string) =>
  screen.getByRole<HTMLInputElement>("radio", { name })

async function select(mode: "Inline" | "Pretty") {
  fireEvent.click(radio(mode))
  await waitFor(() =>
    expect(preview().closest(".commandText")?.getAttribute("data-mode")).toBe(
      mode.toLowerCase(),
    ),
  )
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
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
    ["command", "%command%"],
    ["argument", "-dir"],
    ["argument", '"C:\\App Data"'],
    ["argument", '""'],
  ])
  await select("Inline")
  expect(preview().textContent).toBe(command)
  await select("Pretty")
  rerender(view("-new"))
  expect(within(preview()).getByText("-new")).toBeTruthy()
  expect(within(preview()).queryByText("mangohud")).toBeNull()
})

test("remembers only the desktop mode across mounts and keeps the empty state", async () => {
  localStorage.setItem("dlo.desktop.currentCommandExpanded", "true")
  localStorage.setItem("dlo.desktop.currentCommandMode", "unknown")
  const { unmount } = render(view(""))
  expect(preview().textContent).toBe("(empty)")
  expect(radio("Pretty").checked).toBe(true)
  await select("Inline")
  expect(localStorage.getItem("dlo.desktop.currentCommandMode")).toBe("inline")
  expect(preview().textContent).toBe("(empty)")
  unmount()
  render(view("%command% -new"))
  expect(radio("Inline").checked).toBe(true)
  expect(preview().textContent).toBe("%command% -new")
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
  expect(preview().textContent).toBe(command)
})
