import { get_info, has_shell_script } from "../../api"
import { bindSteamAccount } from "./account"
import { DeckyPlatformAdapter } from "./platform"
import { SteamDeckyStoreAdapter } from "./steam"

let session = await bindSteamAccount(get_info)

// Decky can invoke the same synchronous factory again after dismount.
// A stale login must go through the normal guarded sign-in path.
export function createDeckyAdapters(onSignIn?: (account: number) => void) {
  const platformAdapter = new DeckyPlatformAdapter(
    session.isCurrent()
      ? session
      : {
          retry: session.retry,
          verifyPreferences: undefined,
          isCurrent: () => false,
          account: undefined,
          legacy: false,
        },
  )
  // Keep the validated identity for reloads after a delayed login, so the
  // next factory immediately joins that account’s write and restoration fences.
  platformAdapter.onSignIn = (account, current) => {
    onSignIn?.(account)
    session = current
  }
  const storeAdapter = new SteamDeckyStoreAdapter(
    {
      getInfo: platformAdapter.getInfo,
      onInfoReady: platformAdapter.onInfoReady,
      isLauncherReady: has_shell_script,
      readShortcut: platformAdapter.readShortcut,
    },
    platformAdapter.isCurrent,
  )
  return { platformAdapter, storeAdapter }
}
export * from "./steam"
