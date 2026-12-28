import { invoke } from "@tauri-apps/api/core"
import { afterEach, expect, test, vi } from "vitest"
import { fetchNoCors, readClipboardText } from "./store-platform"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))
const read = vi.mocked(invoke)
const url = "https://example.test/store.json"

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

test("passes only the URL to the Store reader and preserves JSON and status", async () => {
  read.mockResolvedValueOnce({ status: 200, body: [{ name: "test" }] })
  const response = await fetchNoCors(url, {
    credentials: "omit",
    cache: "no-store",
  })
  expect(read).toHaveBeenCalledWith("read_store_json", { url })
  expect(response.ok).toBe(true)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual([{ name: "test" }])
  read.mockResolvedValueOnce({ status: 404 })
  expect(await fetchNoCors(url)).toMatchObject({ ok: false, status: 404 })
  read.mockResolvedValueOnce({ status: 200 })
  await expect((await fetchNoCors(url)).json()).rejects.toThrow(
    "Invalid Store JSON",
  )
})

test("rejects mutations and cancellation and propagates transport errors", async () => {
  await expect(fetchNoCors(url, { method: "POST" })).rejects.toThrow(
    "read-only",
  )
  const controller = new AbortController()
  controller.abort(new Error("Cancelled"))
  await expect(fetchNoCors(url, { signal: controller.signal })).rejects.toThrow(
    "Cancelled",
  )
  expect(read).not.toHaveBeenCalled()
  read.mockRejectedValueOnce("Offline")
  await expect(fetchNoCors(url)).rejects.toThrow("Offline")
  read.mockRejectedValueOnce(new Error("Offline"))
  await expect(fetchNoCors(url)).rejects.toThrow("Offline")
})

test("reads only text on a paste action and respects clipboard denial", async () => {
  const readText = vi.fn().mockResolvedValueOnce(url)
  const userActivation = { isActive: false }
  vi.stubGlobal("navigator", { clipboard: { readText }, userActivation })
  const element = document.createElement("div")
  await expect(readClipboardText(element)).rejects.toThrow("unavailable")
  expect(readText).not.toHaveBeenCalled()
  userActivation.isActive = true
  expect(await readClipboardText(element)).toBe(url)
  readText.mockRejectedValueOnce(new Error("Denied"))
  await expect(readClipboardText(element)).rejects.toThrow("Denied")
  expect(read).not.toHaveBeenCalled()
})
