// Passed as a fixed function to the verified store context. All arguments are
// structured values, including paths and launch options. Never evaluate them.
async function shortcutDetails({ account, entries, change, deadline }) {
  const valid = () =>
    location.origin === "https://steamloopback.host" &&
    globalThis.App?.m_CurrentUser?.strSteamID === account
  const apps = globalThis.SteamClient?.Apps
  const unavailable = { error: "unavailable" }
  if (
    !valid() ||
    typeof apps?.RegisterForAppDetails !== "function" ||
    typeof apps.SetAppLaunchOptions !== "function" ||
    (change && entries.length !== 1)
  )
    return []

  // As in the Decky adapter, a setter acknowledgement is not proof of a
  // write. Keep the same details subscription until the new field arrives.
  function read({ id, name, exe, dir }) {
    return new Promise((resolve) => {
      let subscription,
        done = false,
        issued = false
      let timer = setTimeout(
        () => finish(unavailable),
        Math.max(0, deadline - Date.now()),
      )
      function finish(result) {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(result)
        subscription?.unregister()
      }
      function details(data) {
        if (done) return
        try {
          if (!valid()) return finish({ error: "account" })
          if (
            !Number.isInteger(data?.unAppID) ||
            data.unAppID < -0x80000000 ||
            data.unAppID > 0xffffffff ||
            data.unAppID >>> 0 !== id ||
            data.strDisplayName !== name ||
            data.strShortcutExe !== exe ||
            (data.strShortcutStartDir ?? "") !== dir
          )
            return finish({ error: "identity" })
          const value = data.strShortcutLaunchOptions
          // A synchronous cached notification may precede the shortcut
          // field. Keep the original deadline and recheck all identity fields
          // on the next notification. Never use the regular app field.
          if (!issued && value === undefined) return
          if (typeof value !== "string") return finish(unavailable)
          if (issued) {
            if (value === change.value) return finish({ value })
            if (value !== change.expected)
              return finish({ error: "unconfirmed" })
            return
          }
          if (Date.now() >= deadline) return finish(unavailable)
          if (change && value !== change.expected)
            return finish({ error: "stale" })
          if (!change || value === change.value) return finish({ value })
          issued = true
          clearTimeout(timer)
          timer = setTimeout(() => finish({ error: "unconfirmed" }), 5000)
          apps.SetAppLaunchOptions(id, change.value)
        } catch {
          finish(issued ? { error: "unconfirmed" } : unavailable)
        }
      }
      try {
        if (!valid() || Date.now() >= deadline) return finish(unavailable)
        subscription = apps.RegisterForAppDetails(id, details)
        if (done) subscription?.unregister()
      } catch {
        finish(unavailable)
      }
    })
  }
  const results = []
  for (let i = 0; i < entries.length; i += 32) {
    results.push(...(await Promise.all(entries.slice(i, i + 32).map(read))))
  }
  return valid() ? results : []
}
