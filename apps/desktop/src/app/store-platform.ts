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

// Called synchronously by the Add Store paste button in its own webview.
export async function readClipboardText(element: HTMLElement): Promise<string> {
  const nav = element.ownerDocument.defaultView?.navigator
  if (nav?.userActivation?.isActive === false || !nav?.clipboard?.readText)
    throw new Error(
      "Clipboard reading is unavailable. Paste into the URL field.",
    )
  return nav.clipboard.readText()
}
