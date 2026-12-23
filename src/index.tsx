import { staticClasses } from "@decky/ui"
import { definePlugin, routerHook } from "@decky/api"
import { FaTerminal } from "react-icons/fa"
import {
  batchCreateLaunchOptionsEventType,
  importRecipeEventType,
  LaunchOption,
  Recipe,
  routes,
} from "./core/shared"
import { LaunchOptionsPage } from "./teams/launch-options/views"
import { AppLaunchOptionsPage } from "./teams/launch-options/views/[_appid]"
import { EnvironmentVariableMergesPage } from "./teams/environment-variable-merges/views"
import { PluginProvider } from "./components/plugin-provider"
import contextMenuPatch from "./patches/context-menu"
import { libraryAppPatch } from "./patches/library-app"
import { Content } from "./components/content"
import {
  batchCreateLaunchOptions,
  importRecipe,
} from "./components/batch-add-launch-options"
import { registerAppLaunchOptionsApi } from "./app-launch-options-api"
import {
  applyProfileLaunchOptions,
  launchOptionsLifecycle,
  platformAdapter,
  restoreAppLaunchOptions,
  storeAdapter,
} from "./adapters/decky"
import {
  launchOptionsSyncService,
  preferencesStore,
  settingsService,
} from "./stores"

export default definePlugin(() => {
  settingsService.queryClient.mount()
  routerHook.addRoute(routes.appLaunchOptions(), () => {
    return (
      <PluginProvider>
        <AppLaunchOptionsPage />
      </PluginProvider>
    )
  })
  routerHook.addRoute(routes.launchOptionsManagerItem(), () => {
    return (
      <PluginProvider>
        <LaunchOptionsPage />
      </PluginProvider>
    )
  })
  routerHook.addRoute(routes.environmentVariableMergesManagerItem(), () => {
    return (
      <PluginProvider>
        <EnvironmentVariableMergesPage />
      </PluginProvider>
    )
  })
  const menuPatches = contextMenuPatch()
  const libraryAppPatchResult = libraryAppPatch()
  const previousRestoration = window.dloLaunchOptionsRestored
  let pendingRestoration = previousRestoration
  const startupWrites: Promise<void>[] = []
  let stopStartup = () => {}
  const stopped = new Promise<undefined>((resolve) => {
    stopStartup = () => resolve(undefined)
  })
  // Recovery also needs the bounded metadata retries when no view is open.
  let stopMetadata: () => void
  const metadata = new Promise<
    Awaited<ReturnType<typeof platformAdapter.getInfo>>
  >((resolve) => {
    stopMetadata = platformAdapter.observeInfo(resolve)
  })
  void Promise.race([
    Promise.all([
      previousRestoration,
      settingsService.load(),
      metadata,
      storeAdapter.isLauncherReady(),
    ]),
    stopped,
  ])
    .finally(() => stopMetadata())
    .then(async (ready) => {
      if (!ready || !launchOptionsLifecycle.active) return
      const [restored, settings, info, hasShellScript] = ready
      if (!settings || !hasShellScript) return
      // Only Steam writes belong in the unload barrier. Backend requests can
      // remain pending forever if Decky restarts their plugin process.
      await Promise.allSettled(
        Object.keys(settings.profiles).map((appid) =>
          launchOptionsSyncService.runForProfile(appid, async () => {
            if (!launchOptionsLifecycle.active) return
            // Apply may have changed the original while recovery was queued.
            const profile = settingsService.persisted()?.profiles[appid]
            if (!profile) return
            const write = applyProfileLaunchOptions(
              Number(appid),
              profile,
              info,
              preferencesStore.state.autoManageByScope,
              restored?.[appid],
            )
            startupWrites.push(write)
            await write
          }),
        ),
      )
      if (launchOptionsLifecycle.active) pendingRestoration = undefined
    })
    .catch((error) => {
      console.error("DLO startup recovery failed", error)
    })

  function onBatchCreateLaunchOptions(
    event: CustomEvent<Partial<LaunchOption>[]>,
  ) {
    batchCreateLaunchOptions(event.detail)
  }

  function onImportRecipe(event: CustomEvent<Recipe>) {
    importRecipe(event.detail)
  }

  window.addEventListener(
    batchCreateLaunchOptionsEventType as any,
    onBatchCreateLaunchOptions,
  )
  window.addEventListener(importRecipeEventType as any, onImportRecipe)
  const unregisterAppLaunchOptionsApi = registerAppLaunchOptionsApi()
  ;(window as any).hasDeckyLaunchOptions = true
  return {
    name: "Launch Options",
    titleView: <div className={staticClasses.Title}>Launch Options</div>,
    content: (
      <PluginProvider>
        <Content />
      </PluginProvider>
    ),
    icon: <FaTerminal />,
    onDismount() {
      launchOptionsLifecycle.active = false
      stopStartup()
      Object.values(routes).forEach((route) => {
        routerHook.removeRoute(route())
      })
      menuPatches?.unpatch()
      routerHook.removePatch(...libraryAppPatchResult)
      const settings = settingsService.persisted()
      settingsService.dispose()
      settingsService.queryClient.unmount()
      const info = platformAdapter.cachedInfo
      // Decky does not await onDismount. The next instance waits for these
      // callbacks so an old restoration cannot overwrite startup recovery.
      window.dloLaunchOptionsRestored = Promise.all([
        pendingRestoration,
        Promise.allSettled(startupWrites),
      ]).then(async ([pending]) => {
        const restored = { ...pending }
        await Promise.allSettled(
          Object.entries(settings?.profiles ?? {}).map(
            async ([appid, profile]) => {
              const result = await restoreAppLaunchOptions(
                Number(appid),
                profile,
                info,
              )
              if (result) restored[appid] = result
            },
          ),
        )
        return restored
      })
      window.removeEventListener(
        batchCreateLaunchOptionsEventType as any,
        onBatchCreateLaunchOptions,
      )
      window.removeEventListener(importRecipeEventType as any, onImportRecipe)
      unregisterAppLaunchOptionsApi()
      delete (window as any).hasDeckyLaunchOptions
    },
  }
})
