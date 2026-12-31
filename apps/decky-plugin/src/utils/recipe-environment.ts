type Platform = "windows" | "linux"

export async function detectRecipePlatform(): Promise<Platform | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const system = globalThis.SteamClient?.System
    if (system?.GetOSType) {
      const os = await Promise.race([
        system.GetOSType(),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), 500)
        }),
      ])
      // Steam EOSType ranges are inclusive. Respect an explicit Unknown or
      // unsupported OS even when the browser advertises a different platform.
      if (os !== undefined) {
        if (!Number.isInteger(os)) return undefined
        if (os >= 0 && os <= 20) return "windows"
        if (os >= -203 && os <= -182) return "linux"
        return undefined
      }
    }
  } catch {
    // Some Steam CEF versions expose the method but cannot service the call.
  } finally {
    clearTimeout(timer)
  }

  try {
    const nav = globalThis.navigator as Navigator & {
      userAgentData?: { platform?: string }
    }
    const platform = nav?.userAgentData?.platform || nav?.platform
    if (/^(windows|win32|win64)$/i.test(platform)) return "windows"
    if (/^linux(\s|$)/i.test(platform)) return "linux"
  } catch {
    // Restricted browser globals must not prevent the plugin from loading.
  }
  return undefined
}

// Resolve once before registering any import handlers. Review stays synchronous.
export const deckyRecipePlatform = await detectRecipePlatform()
