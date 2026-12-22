import { get_shortcut_launch_options, has_shell_script } from "../../api"
import { DeckyPlatformAdapter } from "./platform"
import { SteamDeckyStoreAdapter } from "./steam"

export const platformAdapter = new DeckyPlatformAdapter()
export const storeAdapter = new SteamDeckyStoreAdapter({
  getInfo: platformAdapter.getInfo,
  isLauncherReady: has_shell_script,
  readShortcut: get_shortcut_launch_options,
})
export * from "./steam"
