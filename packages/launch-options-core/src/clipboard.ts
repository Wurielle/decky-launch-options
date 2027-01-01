import type {
  Notification,
  PlatformAdapter,
  StoreCapabilities,
} from "./adapters/index.ts"

export async function copyCommand(
  platform: Pick<PlatformAdapter, "copyToClipboard">,
  capabilities: Pick<StoreCapabilities, "copyCommand">,
  command: string,
): Promise<Notification> {
  if (capabilities.copyCommand && platform.copyToClipboard) {
    try {
      await platform.copyToClipboard(command)
      return {
        tone: "success",
        title: "Copied to clipboard",
        body: command || "(empty)",
      }
    } catch {
      // Some hosts expose the clipboard but reject access at runtime.
    }
  }
  return { tone: "error", title: "Copy failed", body: "Clipboard unavailable." }
}
