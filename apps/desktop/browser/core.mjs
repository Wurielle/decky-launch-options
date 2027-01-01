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
let artwork = new Map()
export const convertFileSrc = (id) => artwork.get(id) ?? "data:,"

// Keep file choices inside this tab. The browser does not disclose a full
// executable path and the preview never runs it. Only the name is modeled.
let windows = false
let log
function pick(accept = "") {
  return new Promise((resolve) => {
    const input = document.createElement("input")
    input.type = "file"
    input.accept = accept
    input.oncancel = () => resolve(null)
    input.onchange = () => resolve(input.files?.[0] ?? null)
    if (input.showPicker) input.showPicker()
    else input.click()
  })
}

// These switches model an installed desktop in this tab only. Never forward
// host settings to the preview server, including when using the live library.
const desktopKeys = ["showTrayIcon", "closeToTray", "startAtLogin"]
function desktopPreferences() {
  const values = Object.fromEntries(
    desktopKeys.map((name) => [
      name,
      sessionStorage.getItem("dlo.browser." + name) !== "false",
    ]),
  )
  return {
    ...values,
    trayAvailable: values.showTrayIcon,
    loginAvailable: true,
    trayError: null,
    loginError: null,
  }
}

export async function invoke(command, args) {
  if (command === "get_desktop_preferences") return desktopPreferences()
  if (command === "set_desktop_preference") {
    if (!desktopKeys.includes(args?.key) || typeof args.value !== "boolean")
      throw new Error("Unable to save preferences.")
    sessionStorage.setItem("dlo.browser." + args.key, String(args.value))
    return desktopPreferences()
  }
  if (command === "pick_file") {
    const file = await pick()
    if (!file) return null
    return (windows ? "C:\\Preview\\" : "/preview/") + file.name
  }
  if (command === "get_debug_log")
    return banner?.hasAttribute("data-fixtures")
      ? "Sample run log · Orbit Workshop\nLaunch options: -windowed"
      : null
  if (command === "pick_log_file") {
    log = null
    const file = await pick(".log")
    if (!file) return null
    if (!/\.log$/i.test(file.name))
      throw new Error("Choose a .log file inside ~/.dlor/logs.")
    log = file
    return log.name
  }
  if (command === "read_log_file") {
    const file = log
    if (!file || args?.path !== file.name)
      throw new Error("This log no longer exists or is not a regular file.")
    const limit = 1024 * 1024
    return {
      path: file.name,
      content: await file.slice(-limit).text(),
      truncated: file.size > limit,
    }
  }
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
    windows = !result.Ok.usesRunner
    artwork = new Map()
    for (const game of games) {
      artwork.set(String(game.appId), game.cover)
      artwork.set("logo-" + game.appId, game.logo)
    }
  }
  return result.Ok
}
