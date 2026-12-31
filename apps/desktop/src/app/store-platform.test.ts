import { invoke } from "@tauri-apps/api/core"
import { afterEach, expect, test, vi } from "vitest"
import { fetchNoCors, readClipboardText } from "./store-platform"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))
const read = vi.mocked(invoke)
const url = "https://example.test/store.json"

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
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
  const { signal } = new AbortController()
  await expect(readClipboardText(element, signal)).rejects.toThrow(
    "unavailable",
  )
  expect(readText).not.toHaveBeenCalled()
  userActivation.isActive = true
  expect(await readClipboardText(element, signal)).toBe(url)
  readText.mockRejectedValueOnce(new Error("Denied"))
  await expect(readClipboardText(element, signal)).rejects.toThrow("Denied")
  expect(read).not.toHaveBeenCalled()
})

test.each(["denied", "unsupported", "granted"])(
  "a rejected clipboard read retries at most once and only with a grant (%s)",
  async (state) => {
    const error = new DOMException("Read denied", "NotAllowedError")
    const readText = vi.fn().mockRejectedValue(error)
    const query = vi.fn(async () => {
      if (state === "unsupported") throw new TypeError("Unsupported permission")
      return Object.assign(new EventTarget(), { state })
    })
    vi.stubGlobal("navigator", {
      clipboard: { readText },
      permissions: { query },
    })
    vi.spyOn(document, "hasFocus").mockReturnValue(true)
    const { signal } = new AbortController()
    await expect(readClipboardText(document.body, signal)).rejects.toBe(error)
    expect(readText).toHaveBeenCalledTimes(state === "granted" ? 2 : 1)
  },
)

async function pendingGrant() {
  vi.useFakeTimers()
  const error = new DOMException("Not focused", "NotAllowedError")
  const readText = vi.fn().mockRejectedValueOnce(error).mockResolvedValue(url)
  const permission = Object.assign(new EventTarget(), { state: "prompt" })
  const query = vi.fn().mockResolvedValue(permission)
  vi.stubGlobal("navigator", {
    clipboard: { readText },
    permissions: { query },
  })
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false)
  const controller = new AbortController()
  const result = readClipboardText(document.body, controller.signal).catch(
    (reason: unknown) => reason,
  )
  await vi.advanceTimersByTimeAsync(0)
  return {
    result,
    error,
    readText,
    controller,
    change(state: PermissionState) {
      permission.state = state
      permission.dispatchEvent(new Event("change"))
    },
    refocus() {
      focus.mockReturnValue(true)
      window.dispatchEvent(new Event("focus"))
    },
  }
}

test.each(["focus", "grant"])(
  "a paste waits for both focus and a delayed grant (%s first)",
  async (first) => {
    const { readText, result, change, refocus } = await pendingGrant()
    if (first === "focus") refocus()
    else change("granted")
    await vi.advanceTimersByTimeAsync(30)
    expect(readText).toHaveBeenCalledTimes(1)
    if (first === "focus") change("granted")
    else refocus()
    expect(await result).toBe(url)
    expect(readText).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  },
)

test.each(["denial", "abort", "timeout"])(
  "a late grant cannot resume a paste after %s",
  async (reason) => {
    const { error, readText, result, controller, change, refocus } =
      await pendingGrant()
    if (reason === "abort") controller.abort()
    else if (reason === "denial") change("denied")
    else await vi.runAllTimersAsync()
    expect(await result).toBe(error)
    expect(vi.getTimerCount()).toBe(0)
    change("granted")
    refocus()
    expect(readText).toHaveBeenCalledTimes(1)
  },
)
