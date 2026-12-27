// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
  document.body.replaceChildren()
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
