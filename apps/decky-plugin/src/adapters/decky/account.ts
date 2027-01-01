import { isSteamAccount } from "launch-options-core/account-preferences"

function accountId(steamId?: string) {
  if (!steamId || !/^[0-9]{17}$/.test(steamId)) return
  const id = Number(BigInt(steamId) - 76561197960265728n)
  return isSteamAccount(id) ? id : undefined
}

// Steam keeps this registration across Decky reloads and exposes no unregister
// handle. Keep a single observer, without retaining any plugin services.
function observeUser() {
  if (!SteamClient.User?.RegisterForCurrentUserChanges) return
  const host = window as Window & {
    dloSteamUser?: { id?: number; revision: number }
  }
  if (host.dloSteamUser) return host.dloSteamUser
  const user = {
    id: accountId(window.App?.m_CurrentUser?.strSteamID),
    revision: 0,
  }
  SteamClient.User.RegisterForCurrentUserChanges((current) => {
    const next = accountId(current?.strSteamID)
    if (user.id !== next) user.revision++
    user.id = next
  })
  return (host.dloSteamUser = user)
}

// One bundle owns one account. A switch invalidates delayed callbacks, even
// if the same user signs in again before the old bundle is dismounted.
export async function bindSteamAccount(
  getInfo: () => Promise<{ ACTIVE_USER?: number | null }>,
) {
  const observed = observeUser()
  let id: number | undefined
  let legacy = false
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const query = SteamClient.WebChat?.GetCurrentUserAccountID
      ? SteamClient.WebChat.GetCurrentUserAccountID()
      : undefined
    // Older clients may expose neither Steam user API. Only then consult
    // the backend's verified loginusers.vdf identity for initial binding.
    const result = await Promise.race([
      query ?? (window.App?.m_CurrentUser || observed ? undefined : getInfo()),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 2000)
      }),
    ])
    if (typeof result === "object" && result !== null) {
      legacy = !("ACTIVE_USER" in result)
      id = result.ACTIVE_USER ?? undefined
    } else id = result
  } catch {
    // The Steam UI also exposes the signed-in user's full SteamID.
  } finally {
    clearTimeout(timer)
  }
  const initial = window.App?.m_CurrentUser?.strSteamID
  const account = isSteamAccount(id) ? id : (accountId(initial) ?? observed?.id)
  const revision = observed?.revision
  if (observed && observed.id === undefined) observed.id = account
  function isCurrent() {
    const live = window.App?.m_CurrentUser?.strSteamID
    return (
      (legacy || account !== undefined) &&
      ((initial === undefined && live === undefined) ||
        accountId(live) === account) &&
      (!observed || (observed.revision === revision && observed.id === account))
    )
  }
  // A backend-only or WebChat-only login has no synchronous change signal.
  // Refresh it before a local preference write, which has no backend guard.
  const verifyPreferences =
    !observed && initial === undefined && account
      ? async () => {
          const live = await bindSteamAccount(getInfo)
          if (live.account !== account || !live.isCurrent())
            throw new Error("Library changed. Reload before editing.")
        }
      : undefined
  return {
    account,
    isCurrent,
    legacy,
    verifyPreferences,
    retry: () => bindSteamAccount(getInfo),
  }
}
