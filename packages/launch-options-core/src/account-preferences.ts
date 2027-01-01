import type { PlatformAdapter, PreferencesState } from "./adapters/index.ts"

export function isSteamAccount(id: unknown): id is number {
  return (
    typeof id === "number" && Number.isInteger(id) && id > 0 && id <= 0xffffffff
  )
}

type Switches = PreferencesState["autoManageByScope"]
type Saved = Partial<PreferencesState> & {
  autoManageByAccount?: Record<string, Switches>
}

function record(value: unknown) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

// Keep the pre-upgrade switches as the fallback for every unmigrated account.
// One synchronous host write publishes the UI and the current account's changes.
export function steamPreferences(
  account: number | undefined,
  read: () => Saved,
  write: (value: Saved) => void,
): PlatformAdapter["preferences"] {
  const key = isSteamAccount(account) ? "steam." + account : undefined
  const disabled = { steam: false, "steam-non-steam": false }
  function saved() {
    const data = read()
    if (
      !record(data) ||
      (data.autoManageByAccount !== undefined &&
        !record(data.autoManageByAccount))
    )
      throw new Error("Invalid automatic management preferences")
    return data
  }
  return {
    load() {
      const { autoManageByAccount, autoManageByScope, ...ui } = saved()
      if (!key) return { ...ui, autoManageByScope: disabled }
      const scopes = autoManageByAccount?.[key]
      for (const flags of [autoManageByScope, scopes]) {
        if (
          flags !== undefined &&
          (!record(flags) ||
            Object.values(flags).some((value) => typeof value !== "boolean"))
        )
          throw new Error("Invalid automatic management preferences")
      }
      return { ...ui, autoManageByScope: { ...autoManageByScope, ...scopes } }
    },
    save({ autoManageByScope, ...ui }) {
      const data = saved()
      if (key) {
        data.autoManageByAccount = {
          ...data.autoManageByAccount,
          [key]: autoManageByScope,
        }
      } else if (Object.values(autoManageByScope).some(Boolean)) {
        throw new Error("Library changed. Reload before editing.")
      }
      write({ ...data, ...ui })
    },
  }
}
