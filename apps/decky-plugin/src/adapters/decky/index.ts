import { get_info, has_shell_script } from "../../api"
import { bindSteamAccount } from "./account"
import { DeckyPlatformAdapter } from "./platform"
import { launchOptionsLifecycle, SteamDeckyStoreAdapter } from "./steam"

const session = await bindSteamAccount(get_info)
export const platformAdapter = new DeckyPlatformAdapter(session)
launchOptionsLifecycle.isCurrent = platformAdapter.isCurrent
export const storeAdapter = new SteamDeckyStoreAdapter({
  getInfo: platformAdapter.getInfo,
  onInfoReady: platformAdapter.onInfoReady,
  isLauncherReady: has_shell_script,
  readShortcut: platformAdapter.readShortcut,
})
export * from "./steam"
