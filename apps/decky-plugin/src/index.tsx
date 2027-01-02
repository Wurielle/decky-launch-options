import { staticClasses } from "@decky/ui"
import { definePlugin, routerHook } from "@decky/api"
import { FaTerminal } from "react-icons/fa"
import {
  batchCreateLaunchOptionsEventType,
  importRecipeEventType,
  LaunchOption,
  Recipe,
  routes,
} from "launch-options-core/shared"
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
  isSteamProfileKey,
  restoreAppLaunchOptions,
  resumeRestoration,
} from "./adapters/decky"
import { createPluginServices } from "./stores"
import { legacyRecovery } from "./legacy-recovery"

let dismount: (() => void) | undefined

export default definePlugin(() => {
  dismount?.()
  const services = createPluginServices()
  const {
    presetPersistence,
    settings: settingsService,
    preferences: preferencesStore,
    sync: launchOptionsSyncService,
    store: storeAdapter,
    platform: platformAdapter,
    lifecycle: launchOptionsLifecycle,
  } = services
  settingsService.queryClient.mount()
  void presetPersistence.start()
  routerHook.addRoute(routes.recipeStores(), () => (
    <PluginProvider services={services}>
      <RecipeStorePage initialTab="stores" />
    </PluginProvider>
  ))
  routerHook.addRoute(routes.recipeStore(), () => (
    <PluginProvider services={services}>
      <RecipeStorePage />
    </PluginProvider>
  ))
  routerHook.addRoute(routes.appLaunchOptions(), () => {
    return (
      <PluginProvider services={services}>
        <AppLaunchOptionsPage />
      </PluginProvider>
    )
  })
  routerHook.addRoute(routes.launchOptionsManagerItem(), () => {
    return (
      <PluginProvider services={services}>
        <LaunchOptionsPage />
      </PluginProvider>
    )
  })
  routerHook.addRoute(routes.environmentVariableMergesManagerItem(), () => {
    return (
      <PluginProvider services={services}>
        <EnvironmentVariableMergesPage />
      </PluginProvider>
    )
  })
  const menuPatches = contextMenuPatch(services)
  const libraryAppPatchResult = libraryAppPatch(services)
  // Decky may still be signing in during the first settings load. Keep the
  // account and promise together, and check ownership only when used.
  const restorationAccount = window.dloRestorationAccount
  const legacy = legacyRecovery(services)
  const previousRestoration =
    restorationAccount !== undefined &&
    (platformAdapter.awaitingLogin ||
      restorationAccount === platformAdapter.account)
      ? window.dloLaunchOptionsRestored
      : undefined
  const awaitingRestoration =
    platformAdapter.awaitingLogin &&
    (previousRestoration !== undefined || !!legacy)
  const ownsRestoration = () =>
    !platformAdapter.awaitingLogin &&
    restorationAccount === platformAdapter.account
  const { retiredHandoffs } = launchOptionsLifecycle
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
  // Let a delayed startup probe recover closed apps even after new Apply
  // requests have stopped waiting for it. Never bypass the prior Steam writes.
  let releaseTimer: ReturnType<typeof setTimeout> | undefined
  let scheduling = true
  const deadline = new Promise<void>((resolve) => {
    const start = () => {
      if (scheduling) releaseTimer = setTimeout(resolve, 5000)
    }
    // The old setter can outlast the readiness deadline. Reserve the first
    // turn in the app queue after unload, even for an already open page.
    if (legacy) void legacy.ready.then(start)
    else start()
  })
  async function loadAfterLogin(error: unknown) {
    // All initial identity reads can finish before login. Reuse the first
    // successful panel/API retry without polling or accepting a draft.
    if (
      !awaitingRestoration ||
      !launchOptionsLifecycle.active ||
      settingsService.persisted()
    )
      throw error
    let unsubscribe: () => void
    const loaded = new Promise<void>((resolve) => {
      unsubscribe = settingsService.store.subscribe(() => {
        if (settingsService.persisted()) resolve()
      })
    })
    await Promise.race([loaded, stopped]).finally(() => unsubscribe())
    return launchOptionsLifecycle.active && (ownsRestoration() || legacy)
      ? settingsService.persisted()
      : undefined
  }
  async function loadForRecovery() {
    // The deadline releases callers while recovery continues for closed games.
    // Never use a provisional read to authorize a Steam write.
    while (launchOptionsLifecycle.active) {
      if (settingsService.isWritePending?.()) {
        if (!settingsService.whenWriteSettled) return
        await Promise.race([settingsService.whenWriteSettled(), stopped])
        if (!launchOptionsLifecycle.active) return
      }
      const settings = await settingsService.load().catch(loadAfterLogin)
      if (!settings || !settingsService.isWritePending?.()) return settings
    }
    return undefined
  }
  const scheduled = Promise.race([
    Promise.all([
      previousRestoration,
      loadForRecovery(),
      metadata,
      storeAdapter.isLauncherReady(),
      legacy?.ready,
    ]),
    stopped,
  ])
    .finally(() => {
      scheduling = false
      clearTimeout(releaseTimer)
      stopMetadata()
    })
    .then((ready) => {
      if (!ready || !launchOptionsLifecycle.active) return
      const [pending, settings, info, hasShellScript] = ready
      const restored = ownsRestoration() ? pending : undefined
      if (!settings || !hasShellScript || legacy?.failed) return
      // Queue recovery before any page or API Apply can replace a wrapper
      // left in the reload handoff with the bare launcher.
      const appids = Object.keys(settings.profiles).filter(isSteamProfileKey)
      void Promise.allSettled(
        appids.map((appid) => {
          const finish = launchOptionsSyncService.beginAutomaticApply(appid)
          const recover = async () => {
            if (!launchOptionsLifecycle.active || retiredHandoffs.has(appid))
              return
            if (legacy?.has(appid)) return legacy.recover(appid)
            const confirmed = await applyProfileLaunchOptions(
              launchOptionsLifecycle,
              Number(appid),
              () => {
                // Recheck the confirmed original and pending user edits
                // inside the Steam callback, not when it was registered.
                const profile = settingsService.persisted()?.profiles[appid]
                const visible = settingsService.store.state.profiles[appid]
                if (
                  settingsService.isWritePending?.() ||
                  settingsService.hasOriginalConflict?.(appid) ||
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
              storeAdapter.refreshObservers,
            )
            // A later Reset must retire this handoff even if a different
            // profile is still waiting for its turn in the queue.
            if (confirmed && launchOptionsLifecycle.active && restored?.[appid])
              retiredHandoffs.add(appid)
          }
          return launchOptionsSyncService
            .runForProfile(appid, recover)
            .finally(finish)
        }),
      )
    })
    .catch((error) => {
      if (launchOptionsLifecycle.active)
        console.error("DLO startup recovery failed", error)
    })
  let handoffs: Awaited<typeof previousRestoration>
  const ready = Promise.all([
    previousRestoration,
    Promise.race([scheduled, deadline]),
    legacy?.ready,
  ]).then(([restored]) => {
    if (legacy?.failed)
      throw new Error("Launch options changed or could not be verified")
    handoffs = restored
  })
  launchOptionsSyncService.deferApplyUntil(
    ready,
    (appid, current, scope, explicit) => {
      const restored = handoffs?.[appid]
      if (retiredHandoffs.has(appid)) return undefined
      if (!ownsRestoration() || !restored)
        return legacy?.has(appid) && (!explicit || scheduling)
          ? null
          : undefined
      const profile = settingsService.persisted()?.profiles[appid]
      if (
        profile?.originalLaunchOptions !==
        settingsService.store.state.profiles[appid]?.originalLaunchOptions
      )
        return null
      return resumeRestoration(
        restored,
        current,
        scope,
        profile,
        platformAdapter.cachedInfo,
        explicit,
      )
    },
  )

  function onBatchCreateLaunchOptions(
    event: CustomEvent<Partial<LaunchOption>[]>,
  ) {
    batchCreateLaunchOptions(event.detail, services)
  }

  function onImportRecipe(event: CustomEvent<Recipe>) {
    importRecipe(event.detail, services)
  }

  window.addEventListener(
    batchCreateLaunchOptionsEventType as any,
    onBatchCreateLaunchOptions,
  )
  window.addEventListener(importRecipeEventType as any, onImportRecipe)
  const unregisterAppLaunchOptionsApi = registerAppLaunchOptionsApi(services)
  ;(window as any).hasDeckyLaunchOptions = true
  const plugin = {
    name: "Launch Options",
    titleView: <div className={staticClasses.Title}>Launch Options</div>,
    content: (
      <PluginProvider services={services}>
        <Content />
      </PluginProvider>
    ),
    icon: <FaTerminal />,
    onDismount() {
      if (!launchOptionsLifecycle.active) return
      dismount = undefined
      launchOptionsLifecycle.active = false
      stopStartup()
      Object.values(routes).forEach((route) => {
        routerHook.removeRoute(route())
      })
      menuPatches?.unpatch()
      routerHook.removePatch(...libraryAppPatchResult)
      const profiles = settingsService.restorableProfiles()
      const issued = settingsService.inFlightSettings?.()
      void presetPersistence.save()
      presetPersistence.stop()
      settingsService.dispose()
      settingsService.queryClient.unmount()
      const info = platformAdapter.cachedInfo
      // Decky does not await onDismount. The next instance waits for these
      // callbacks so an old restoration cannot overwrite startup recovery.
      // An instance that never signed in cannot consume or reassign a handoff.
      const unsigned = awaitingRestoration && platformAdapter.awaitingLogin
      window.dloRestorationAccount = unsigned
        ? restorationAccount
        : platformAdapter.account
      window.dloLaunchOptionsRestored = Promise.all([
        previousRestoration,
        Promise.allSettled(launchOptionsLifecycle.writes),
        legacy?.ready,
      ]).then(async ([pending]) => {
        const restored = unsigned || ownsRestoration() ? { ...pending } : {}
        for (const appid of retiredHandoffs) delete restored[appid]
        // A missing-launcher recovery has already restored Steam. Preserve
        // its provenance through reload if an edit has since reached disk.
        for (const [appid, recovery] of launchOptionsSyncService.recoveries ??
          []) {
          const profile = profiles?.[appid]
          // An opt-out suspends automatic resumption, but does not turn the
          // restored field into fresh user input on a future manual Apply.
          if (!profile || !isSteamProfileKey(appid)) continue
          restored[appid] = {
            ...recovery,
            automaticRecovery: true,
            pendingOriginalLaunchOptions:
              issued?.profiles[appid]?.originalLaunchOptions ??
              profile.originalLaunchOptions,
          }
        }
        await Promise.allSettled(
          Object.entries(profiles ?? {}).map(async ([appid, profile]) => {
            if (!isSteamProfileKey(appid)) return
            const result = await restoreAppLaunchOptions(
              launchOptionsLifecycle,
              Number(appid),
              profile,
              info,
              issued?.profiles[appid]?.originalLaunchOptions,
            )
            if (result) restored[appid] = result
          }),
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
  dismount = plugin.onDismount
  return plugin
})
