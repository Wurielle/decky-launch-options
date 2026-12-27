// Vite alias for @tauri-apps/api/core in the browser test build only.
const key = "dlo.browser.session"
if (location.hash) {
  sessionStorage.setItem(key, location.hash.slice(1))
  history.replaceState(null, "", "/")
}

new EventSource("/reload").onmessage = () => location.reload()

// Sample edits go to temporary files. Only the live library uses an in-memory overlay.
const banner = document.getElementById("preview")
if (banner && !banner.hasAttribute("data-fixtures"))
  banner.textContent = "Browser preview · Edits stay in memory only"

export const isTauri = () => false
let covers = new Map()
export const convertFileSrc = (id) => covers.get(id) ?? "data:,"

export async function invoke(command, args) {
  if (command === "run_app" || command === "open_app_folder")
    throw new Error(
      "Launching games and opening folders are disabled in browser tests.",
    )
  const response = await fetch("/api", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + sessionStorage.getItem(key),
    },
    body: JSON.stringify({ ...args, command }),
  })
  if (!response.ok)
    throw new Error(
      response.status === 403
        ? "Open the private file link printed by pnpm dev:browser."
        : "Browser test request failed (" + response.status + ").",
    )
  const result = await response.json()
  if ("Err" in result) throw new Error(result.Err)
  if (command === "get_library") {
    const { games } = result.Ok
    covers = new Map(games.map((game) => [String(game.appId), game.cover]))
  }
  return result.Ok
}
