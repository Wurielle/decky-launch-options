import { invoke } from "@tauri-apps/api/core"

interface StoreResponse {
  status: number
  body?: unknown
}

// The shared Store only needs JSON GETs. Never pass RequestInit, cookies,
// credentials or arbitrary headers across the desktop or preview bridge.
export async function fetchNoCors(
  url: string,
  init?: RequestInit,
): Promise<Pick<Response, "ok" | "status" | "json">> {
  if ((init?.method ?? "GET") !== "GET" || init?.body != null)
    throw new Error("Store requests must be read-only.")
  init?.signal?.throwIfAborted()
  const { status, body } = await invoke<StoreResponse>("read_store_json", {
    url,
  }).catch((reason: unknown) => {
    // Tauri rejects Result<_, String> with a bare string. Both renderers
    // use Error.message for query failures.
    throw reason instanceof Error ? reason : new Error(String(reason))
  })
  init?.signal?.throwIfAborted()
  return {
    status,
    ok: status >= 200 && status < 300,
    async json() {
      if (body === undefined) throw new Error("Invalid Store JSON.")
      return body
    },
  }
}

// Focus and the permission change can arrive in either order. Stop waiting
// promptly so an unrelated visit to the window cannot resume this paste.
function waitForClipboardGrant(
  view: Window,
  permission: PermissionStatus,
  signal: AbortSignal,
) {
  return new Promise<boolean>((resolve) => {
    function finish(granted: boolean) {
      view.clearTimeout(timer)
      view.removeEventListener("focus", check)
      permission.removeEventListener?.("change", check)
      signal.removeEventListener("abort", cancel)
      resolve(granted)
    }
    const cancel = () => finish(false)
    function check() {
      if (permission.state === "denied" || signal.aborted) cancel()
      else if (permission.state === "granted" && view.document.hasFocus())
        finish(true)
    }
    const timer = view.setTimeout(cancel, 1000)
    view.addEventListener("focus", check)
    permission.addEventListener?.("change", check)
    signal.addEventListener("abort", cancel)
    check()
  })
}

// Called synchronously by the Add Store paste button in its own webview.
export async function readClipboardText(
  element: HTMLElement,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted()
  const doc = element.ownerDocument
  const view = doc.defaultView
  const nav = view?.navigator
  if (
    !view ||
    nav?.userActivation?.isActive === false ||
    !nav?.clipboard?.readText
  )
    throw new Error(
      "Clipboard reading is unavailable. Paste into the URL field.",
    )
  try {
    return await nav.clipboard.readText()
  } catch (error) {
    // A grant can reject the initial read while the permission prompt has
    // focus. Only a confirmed grant permits a retry without another prompt.
    if ((error as Error | null)?.name !== "NotAllowedError" || signal.aborted)
      throw error
    let permission: PermissionStatus
    try {
      permission = await nav.permissions.query({
        name: "clipboard-read" as PermissionName,
      })
    } catch {
      throw error
    }
    if (
      !(await waitForClipboardGrant(view, permission, signal)) ||
      signal.aborted ||
      permission.state !== "granted" ||
      !doc.hasFocus()
    )
      throw error
    return nav.clipboard.readText()
  }
}
