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
import { RecipeStorePage } from "./teams/recipe-store/views"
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
} from "./adapters/decky"
import {
  launchOptionsSyncService,
  preferencesStore,
  presetPersistence,
  settingsService,
} from "./stores"

export default definePlugin(() => {
  settingsService.queryClient.mount()
  void presetPersistence.start()
  routerHook.addRoute(routes.recipeStores(), () => (
    <PluginProvider>
      <RecipeStorePage initialTab="stores" />
    </PluginProvider>
  ))
  routerHook.addRoute(routes.recipeStore(), () => (
    <PluginProvider>
      <RecipeStorePage />
    </PluginProvider>
  ))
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
  const recovered = new Set<string>()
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
  const scheduled = Promise.race([
    Promise.all([
      previousRestoration,
      settingsService.load(),
      metadata,
      launchOptionsSyncService.isLauncherReady(stopped),
    ]),
    stopped,
  ])
    .finally(() => stopMetadata())
    .then((ready) => {
      if (!ready || !launchOptionsLifecycle.active) return
      const [restored, settings, info, hasShellScript] = ready
      if (!settings || !hasShellScript) return
      // Queue recovery before any page or API Apply can replace a wrapper
      // left in the reload handoff with the bare launcher.
      void Promise.allSettled(
        Object.keys(settings.profiles).map((appid) =>
          launchOptionsSyncService.runForProfile(appid, async () => {
            if (!launchOptionsLifecycle.active) return
            await applyProfileLaunchOptions(
              Number(appid),
              () => {
                // Recheck the confirmed original and pending user edits
                // inside the Steam callback, not when it was registered.
                const profile = settingsService.persisted()?.profiles[appid]
                const visible = settingsService.store.state.profiles[appid]
                if (
                  profile?.originalLaunchOptions !==
                    visible?.originalLaunchOptions ||
                  profile?.disableAutoManageLaunchOptions !==
                    visible?.disableAutoManageLaunchOptions
                )
                  return
                return profile
              },
              info,
              () => preferencesStore.state.autoManageByScope,
              restored?.[appid],
            )
            // A later Reset must retire this handoff even if a different
            // profile is still waiting for its turn in the queue.
            if (launchOptionsLifecycle.active && restored?.[appid])
              recovered.add(appid)
          }),
        ),
      )
    })
    .catch((error) => {
      console.error("DLO startup recovery failed", error)
    })
  launchOptionsSyncService.deferApplyUntil(scheduled)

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
      void presetPersistence.save()
      presetPersistence.stop()
      settingsService.dispose()
      settingsService.queryClient.unmount()
      const info = platformAdapter.cachedInfo
      // Decky does not await onDismount. The next instance waits for these
      // callbacks so an old restoration cannot overwrite startup recovery.
      window.dloLaunchOptionsRestored = Promise.all([
        previousRestoration,
        Promise.allSettled(launchOptionsLifecycle.writes),
      ]).then(async ([pending]) => {
        const restored = { ...pending }
        for (const appid of recovered) delete restored[appid]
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
