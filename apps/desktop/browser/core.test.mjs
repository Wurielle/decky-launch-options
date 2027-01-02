// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest"
import { grantArtwork } from "./artwork.mjs"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
  document.body.replaceChildren()
})

test("artwork grants are private per image and expire on removal", async () => {
  vi.stubGlobal("EventSource", class {})
  const fetch = vi.fn()
  vi.stubGlobal("fetch", fetch)
  const { invoke, convertFileSrc } = await import("./core.mjs")
  const game = { appId: 1799840 }
  const grants = grantArtwork([game], new Map())
  expect(game.cover).toMatch(/^\/cover\/[a-f0-9]{48}$/)
  expect(game.logo).toMatch(/^\/logo\/[a-f0-9]{48}$/)
  expect(grants.get(game.cover)).toEqual({ appId: game.appId, logo: false })
  expect(grants.get(game.logo)).toEqual({ appId: game.appId, logo: true })
  expect(grants.has("/logo-1799840")).toBe(false)
  const refreshed = { appId: game.appId }
  const next = grantArtwork([refreshed], grants)
  expect(refreshed).toEqual(game)
  fetch.mockResolvedValueOnce(Response.json({ Ok: { games: [game] } }))
  await invoke("get_library")
  expect(convertFileSrc("1799840", "artwork")).toBe(game.cover)
  expect(convertFileSrc("logo-1799840", "artwork")).toBe(game.logo)
  expect(convertFileSrc("logo-../1799840", "artwork")).toBe("data:,")
  expect(grantArtwork([], next).size).toBe(0)
  fetch.mockResolvedValueOnce(Response.json({ Ok: { games: [] } }))
  await invoke("get_library")
  expect(convertFileSrc("logo-1799840", "artwork")).toBe("data:,")
})

test.each([false, true])(
  "library refresh keeps the correct preview warning (fixtures: %s)",
  async (fixtures) => {
    const banner = document.createElement("div")
    banner.id = "preview"
    const sample = "Sample library · Browser preview · Temporary edits only"
    if (fixtures) banner.dataset.fixtures = ""
    banner.textContent = fixtures
      ? sample
      : "Browser preview · Temporary edits only"
    document.body.append(banner)
    vi.stubGlobal("EventSource", class {})
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)
    const { invoke, convertFileSrc } = await import("./core.mjs")
    const log = await invoke("get_debug_log")
    if (fixtures) expect(log).toContain("Sample run log")
    else expect(log).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
    const warning = fixtures
      ? sample
      : "Browser preview · Edits stay in memory only"
    expect(banner.textContent).toBe(warning)
    for (const ipcConnected of [true, false]) {
      const games = [{ appId: 7, cover: "/cover/example" }]
      const library = { games, ipcConnected }
      fetch.mockResolvedValueOnce(Response.json({ Ok: library }))
      expect(await invoke("get_library")).toEqual(library)
      expect(convertFileSrc("7")).toBe(games[0].cover)
      expect(banner.textContent).toBe(warning)
    }
  },
)

test("preview file pickers stay local and read only the chosen log tail", async () => {
  vi.stubGlobal("EventSource", class {})
  const fetch = vi.fn()
  vi.stubGlobal("fetch", fetch)
  const { invoke } = await import("./core.mjs")
  const original = HTMLInputElement.prototype.showPicker
  const choose = (file) => {
    HTMLInputElement.prototype.showPicker = function () {
      Object.defineProperty(this, "files", { value: [file] })
      this.dispatchEvent(new Event(file ? "change" : "cancel"))
    }
  }
  try {
    choose(null)
    expect(await invoke("pick_file")).toBeNull()
    expect(await invoke("pick_log_file")).toBeNull()
    choose({ name: "Game Launcher.exe" })
    expect(await invoke("pick_file")).toBe("/preview/Game Launcher.exe")
    await expect(invoke("pick_log_file")).rejects.toThrow("Choose a .log file")
    const slice = vi.fn(() => ({ text: async () => "sample" }))
    choose({ name: "sample.LOG", size: 1024 * 1024 + 1, slice })
    const path = await invoke("pick_log_file")
    await expect(
      invoke("read_log_file", { path: "../other.log" }),
    ).rejects.toThrow()
    expect(slice).not.toHaveBeenCalled()
    expect(await invoke("read_log_file", { path })).toEqual({
      path: "sample.LOG",
      content: "sample",
      truncated: true,
    })
    expect(slice).toHaveBeenCalledWith(-1024 * 1024)
    expect(await invoke("get_debug_log")).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
    fetch.mockResolvedValueOnce(Response.json({ Ok: { games: [] } }))
    await invoke("get_library")
    choose({ name: "Game Launcher.exe" })
    expect(await invoke("pick_file")).toBe("C:\\Preview\\Game Launcher.exe")
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally {
    if (original) HTMLInputElement.prototype.showPicker = original
    else delete HTMLInputElement.prototype.showPicker
  }
})

test("startup and close preferences persist per tab without changing tray availability or calling the host", async () => {
  vi.stubGlobal("EventSource", class {})
  const fetch = vi.fn()
  vi.stubGlobal("fetch", fetch)
  const { invoke } = await import("./core.mjs")
  const read = () => invoke("get_desktop_preferences")
  const write = (key, value) => invoke("set_desktop_preference", { key, value })
  const defaults = {
    startMinimized: true,
    closeToTray: true,
    startAtLogin: true,
    trayAvailable: true,
    loginAvailable: true,
    trayError: null,
    loginError: null,
  }
  expect(await read()).toEqual(defaults)
  sessionStorage.setItem("dlo.browser.showTrayIcon", "false")
  expect(await read()).toEqual(defaults)
  await expect(write("showTrayIcon", false)).rejects.toThrow()
  expect(await write("startMinimized", false)).toEqual({
    ...defaults,
    startMinimized: false,
  })
  await write("closeToTray", false)
  await write("startAtLogin", false)
  await expect(write("trayAvailable", false)).rejects.toThrow()
  await expect(write("startAtLogin", "true")).rejects.toThrow()
  vi.resetModules()
  const reload = await import("./core.mjs")
  expect(await reload.invoke("get_desktop_preferences")).toEqual({
    ...defaults,
    startMinimized: false,
    closeToTray: false,
    startAtLogin: false,
  })
  expect(await write("startMinimized", true)).toEqual({
    ...defaults,
    closeToTray: false,
    startAtLogin: false,
  })
  sessionStorage.clear()
  expect(await read()).toEqual(defaults)
  expect(fetch).not.toHaveBeenCalled()
})
