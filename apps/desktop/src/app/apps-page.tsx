import {
  Alert,
  Badge,
  Box,
  Button,
  Center,
  Dialog,
  Flex,
  Grid,
  Heading,
  HStack,
  IconButton,
  Image,
  Portal,
  Spinner,
  Stack,
  Switch,
  Text,
} from "@chakra-ui/react"
import {
  ArrowDownWideNarrow,
  Copy,
  GitBranch,
  LayoutGrid,
  List,
  RefreshCw,
  Settings,
  Store,
  Terminal,
  X,
} from "lucide-react"
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { SiSteam } from "react-icons/si"
import {
  autoManageLabel,
  shortcutManageLabel,
  optionCounts,
  libraryPreferences,
  type DesktopCore,
} from "./desktop-core"
import { ErrorBanner, StateMessage } from "./state-message"
import { useStore } from "@tanstack/react-store"
import { isSteamAccount } from "launch-options-core/account-preferences"
import type { DefaultTab, LaunchOptionSort } from "launch-options-core/adapters"
import { desktopFont, themeOptions, useDesktopTheme } from "./theme"
import { DesktopSelect } from "./desktop-select"
import { DesktopSwitches, type DesktopPreferences } from "./desktop-preferences"
import { DeveloperOptions } from "./developer-options"
import { copyRunnerCommand } from "./desktop-platform"
import type { RunnerSnapshot } from "./runner"
import { SearchField } from "./search-field"
import { RecipeStore } from "./store/recipe-store"
import { Management } from "./management"
import { Editor } from "./editor"
import { AppCard } from "./app-card"
import { PageHeader } from "./page-header"
import { Backdrop } from "./backdrop"
import { artworkUrl, steamLabel, type InstalledGame } from "./steam"
import type { LibraryState, Destination } from "./use-library"

const dots =
  "radial-gradient(circle at .5px .5px, #ffffff29 .55px, transparent .6px) 0 0 / 2px 2px"
const sidebarWidth = { base: "208px", lg: "248px" }
const sectionLabel = {
  fontSize: "xs",
  fontWeight: "semibold",
  color: "fg.muted",
  letterSpacing: "0.6px",
  px: "3",
  lineHeight: "24px",
}
const navButton = {
  variant: "ghost",
  justifyContent: "start",
  color: "fg",
  gap: "3",
  px: "3",
  borderRadius: "4px",
  fontWeight: "medium",
  _icon: { color: "fg.muted" },
  _hover: { bg: "bg.active" },
  _currentPage: {
    bg: "bg.emphasized",
    color: "brand.emphasis",
    _icon: { color: "inherit" },
    fontWeight: "semibold",
  },
} as const

function LibrarySettings({
  account,
  desktop,
  theme,
  runner,
  notify,
  session,
  showRedists,
  onChange,
}: {
  account?: number
  desktop: DesktopPreferences
  theme: ReturnType<typeof useDesktopTheme>
  runner?: RunnerSnapshot
  notify: LibraryState["notify"]
  session?: DesktopCore
  showRedists: boolean
  onChange: (show: boolean) => void
}) {
  const fallback = useMemo(() => libraryPreferences(account), [account])
  const preferences = session?.preferences ?? fallback
  const prefs = useStore(preferences)
  const [failed, setFailed] = useState(false)
  function save(update: () => void) {
    try {
      update()
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }
  return (
    <Dialog.Root
      closeOnEscape={!desktop.installing}
      closeOnInteractOutside={!desktop.installing}
      onOpenChange={({ open }) => {
        if (open && !desktop.saving) void desktop.load()
      }}
      scrollBehavior="inside"
      placement="center"
      size="sm"
      lazyMount
      unmountOnExit
    >
      <Dialog.Trigger asChild>
        <Button {...navButton}>
          <Settings /> Settings
        </Button>
      </Dialog.Trigger>
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content bg="bg.panel" color="fg">
            <Dialog.Header>
              <Dialog.Title>Settings</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap="5" minW="0" asChild>
                <fieldset disabled={desktop.installing}>
                  {runner && (
                    <Button
                      variant="outline"
                      onClick={() =>
                        void copyRunnerCommand(runner).then(notify)
                      }
                    >
                      <Copy /> Copy DLO command
                    </Button>
                  )}
                  {failed && (
                    <StateMessage role="alert" color="fg.error">
                      Unable to save preferences.
                    </StateMessage>
                  )}
                  <DesktopSelect
                    inSettings
                    label="Home tab"
                    items={[
                      { value: "local", label: "Local" },
                      { value: "active", label: "Active" },
                    ]}
                    value={prefs.defaultTab}
                    onChange={(value) =>
                      save(() =>
                        preferences.setState((state) => {
                          state.defaultTab = value as DefaultTab
                        }),
                      )
                    }
                  />
                  <DesktopSelect
                    inSettings
                    label="Sort launch options"
                    items={[
                      {
                        value: "local-alphabetical",
                        label: "Local - Alphabetical",
                      },
                      { value: "local-active", label: "Local - Active" },
                      {
                        value: "global-alphabetical",
                        label: "Global - Alphabetical",
                      },
                      { value: "global-active", label: "Global - Active" },
                    ]}
                    value={prefs.launchOptionSort}
                    onChange={(value) =>
                      save(() =>
                        preferences.setState((state) => {
                          state.launchOptionSort = value as LaunchOptionSort
                        }),
                      )
                    }
                  />
                  {(
                    [
                      ["steam", autoManageLabel],
                      ["steam-non-steam", shortcutManageLabel],
                      ["useHierarchy", "Enable hierarchy display"],
                      ["showCommands", "Show commands"],
                    ] as const
                  ).map(([key, label]) => (
                    <Switch.Root
                      key={key}
                      disabled={
                        (key === "steam" || key === "steam-non-steam") &&
                        !isSteamAccount(account)
                      }
                      justifyContent="space-between"
                      checked={
                        key === "steam" || key === "steam-non-steam"
                          ? prefs.autoManageByScope[key]
                          : prefs[key]
                      }
                      onCheckedChange={({ checked }) =>
                        save(() =>
                          preferences.setState((state) => {
                            if (key === "steam" || key === "steam-non-steam")
                              state.autoManageByScope[key] = checked
                            else state[key] = checked
                          }),
                        )
                      }
                    >
                      <Switch.HiddenInput />
                      <Switch.Label>{label}</Switch.Label>
                      <Switch.Control>
                        <Switch.Thumb />
                      </Switch.Control>
                    </Switch.Root>
                  ))}
                  <Switch.Root
                    checked={showRedists}
                    onCheckedChange={({ checked }) => onChange(checked)}
                    justifyContent="space-between"
                  >
                    <Switch.HiddenInput />
                    <Switch.Label>Show redistributables</Switch.Label>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                  </Switch.Root>
                  <DesktopSelect
                    inSettings
                    label="Theme"
                    items={themeOptions}
                    value={theme.name}
                    onChange={(value) => save(() => theme.select(value))}
                  />
                  <DesktopSwitches desktop={desktop} />
                  <DeveloperOptions usesRunner={!!runner} />
                </fieldset>
              </Stack>
            </Dialog.Body>
            <Dialog.CloseTrigger asChild>
              <IconButton
                aria-label="Close settings"
                disabled={desktop.installing}
                variant="ghost"
                size="sm"
                color="fg"
              >
                <X />
              </IconButton>
            </Dialog.CloseTrigger>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  )
}

export function AppsPage({
  state,
  desktop,
}: {
  state: LibraryState
  desktop: DesktopPreferences
}) {
  const { library, game, manager, locked, libraryError, loading } = state
  const theme = useDesktopTheme()
  const [query, setQuery] = useState("")
  const [list, setList] = useState(false)
  const [sort, setSort] = useState("recent")
  const [steamOnly, setSteamOnly] = useState(false)
  const { showRedists, setShowRedists } = state
  const [running, setRunning] = useState<number>()
  const [error, setError] = useState<string>()
  const [now, setNow] = useState(Date.now)
  const results = useRef<HTMLDivElement>(null)
  const refreshButton = useRef<HTMLButtonElement>(null)
  const scroll = useRef(0)
  const previous = useRef<number | "refresh">()
  const apps = useMemo(
    () =>
      (library?.games ?? [])
        .filter((app) => showRedists || !app.isRedist)
        .sort(
          (a, b) => b.lastPlayed - a.lastPlayed || a.name.localeCompare(b.name),
        ),
    [library, showRedists],
  )
  // Re-read definitions after leaving the editor even when no Steam write
  // was needed (e.g. global edits with auto-management disabled).
  const counts = useMemo(
    () =>
      game || manager || !library
        ? new Map<number, number>()
        : optionCounts(library.activeUser, apps, library.runner),
    [library, apps, game, manager],
  )
  const steamApps = useMemo(() => apps.filter((app) => !app.shortcutId), [apps])
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase()
    const filtered = (steamOnly ? steamApps : apps).filter(
      (app) =>
        app.name.toLowerCase().includes(term) ||
        String(app.appId).includes(term),
    )
    if (sort === "name") filtered.sort((a, b) => a.name.localeCompare(b.name))
    return filtered
  }, [apps, steamOnly, steamApps, query, sort])
  useEffect(() => {
    if (game || manager || loading) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 60000)
    return () => window.clearInterval(timer)
  }, [game, manager, loading, library])
  // Saving replaces the game snapshot without navigating away from the app.
  const appId = game?.appId
  useLayoutEffect(() => {
    if (appId !== undefined || manager || loading) {
      document.documentElement.scrollTop = 0
      return
    }
    document.documentElement.scrollTop = scroll.current
    if (previous.current && document.activeElement === document.body) {
      const target =
        previous.current === "refresh"
          ? refreshButton.current
          : results.current?.querySelector<HTMLButtonElement>(
              `[data-app-id="${previous.current}"]`,
            )
      target?.focus({ preventScroll: true })
    }
    previous.current = undefined
  }, [appId, manager, loading])
  useLayoutEffect(() => {
    scroll.current = 0
    if (results.current) document.documentElement.scrollTop = 0
  }, [query, sort, list, showRedists, steamOnly])

  // Keep the search, view and scroll position when returning from the editor.
  const backgroundApp = game ?? apps[0]
  const artwork = backgroundApp && artworkUrl(backgroundApp.appId)
  const art = artwork ? `url("${artwork}")` : "none"
  const disabled = locked || !!libraryError
  function refresh() {
    if (!library) previous.current = "refresh"
    setError(undefined)
    state.refresh()
  }
  function manage(collection: Exclude<Destination, number>) {
    if (results.current) scroll.current = document.documentElement.scrollTop
    state.select(collection)
  }
  function open(app: InstalledGame) {
    previous.current = app.appId
    scroll.current = document.documentElement.scrollTop
    setError(undefined)
    state.select(app.appId)
  }
  useEffect(() => setError(undefined), [game?.appId])
  useLayoutEffect(() => {
    if (error && results.current) document.documentElement.scrollTop = 0
  }, [error])
  async function run(app: InstalledGame) {
    setRunning(app.appId)
    setError(undefined)
    try {
      await state.run(app)
    } catch (reason) {
      setError(`Could not run ${app.name}. ${reason}`)
    } finally {
      setRunning(undefined)
    }
  }

  return (
    <Flex
      h={manager ? "var(--page-height)" : undefined}
      minH="var(--page-height)"
      // Neither a reordered card nor a refresh error should move the library.
      overflowAnchor={!game && !manager ? "none" : undefined}
      fontFamily={desktopFont}
      color="fg"
      bg="bg"
    >
      <Flex
        as="aside"
        position="sticky"
        top="var(--page-top)"
        h="var(--page-height)"
        isolation="isolate"
        w={sidebarWidth}
        flexShrink="0"
        direction="column"
        px="3"
        pt="7"
        pb="4"
        gap="6"
        background="var(--dlo-sidebar)"
      >
        <Box
          position="absolute"
          zIndex="-2"
          insetX="0"
          bottom="0"
          h="min(334px,46vh)"
          opacity=".76"
          pointerEvents="none"
        >
          <Backdrop src={artwork} />
          <Box
            position="absolute"
            inset="0"
            background="var(--dlo-sidebar-fade)"
          />
        </Box>
        <Box position="absolute" zIndex="-1" inset="0" background={dots} />
        <Stack minH="0" gap="6" overflowY="auto">
          <HStack minH="10" ps={{ base: "0", lg: "2" }} gap="2">
            <Image src="/icon.svg" alt="" boxSize="7" flexShrink="0" />
            <Text
              fontSize={{ base: "md", lg: "17px" }}
              whiteSpace="nowrap"
              fontWeight="semibold"
              letterSpacing="-0.45px"
            >
              Launch Options
            </Text>
          </HStack>
          <Stack as="nav" aria-label="Library" gap="2">
            <Text {...sectionLabel}>LIBRARY</Text>
            <Button
              {...navButton}
              aria-current={!manager && !steamOnly ? "page" : undefined}
              onClick={() => {
                if (game || manager)
                  return void state.back(() => setSteamOnly(false))
                setSteamOnly(false)
                setQuery("")
                state.refresh()
              }}
            >
              <LayoutGrid /> All apps
            </Button>
            <Button
              {...navButton}
              aria-current={!manager && steamOnly ? "page" : undefined}
              onClick={() => {
                if (game || manager)
                  return void state.back(() => setSteamOnly(true))
                setSteamOnly(true)
                state.refresh()
              }}
            >
              <SiSteam /> {steamLabel}{" "}
              <Badge ms="auto" bg="bg.indicator" color="fg">
                {steamApps.length}
              </Badge>
            </Button>
          </Stack>
          <Stack as="nav" aria-label="Launch options" gap="2">
            <Text {...sectionLabel}>LAUNCH OPTIONS</Text>
            <Button
              {...navButton}
              disabled={locked}
              aria-current={
                manager === "recipeStore" || manager === "recipeStores"
                  ? "page"
                  : undefined
              }
              onClick={() => manage("recipeStore")}
            >
              <Store /> Recipe store
            </Button>
            <Button
              {...navButton}
              disabled={disabled || !library}
              aria-current={manager === "launchOptions" ? "page" : undefined}
              onClick={() => manage("launchOptions")}
            >
              <Terminal /> Launch options
            </Button>
            <Button
              {...navButton}
              disabled={disabled || !library}
              aria-current={
                manager === "environmentVariableMerges" ? "page" : undefined
              }
              onClick={() => manage("environmentVariableMerges")}
              whiteSpace="normal"
              textAlign="start"
              minH="10"
              h="auto"
              py="2"
            >
              <GitBranch /> Env. variable merges
            </Button>
          </Stack>
        </Stack>
        <Stack mt="auto" flexShrink="0">
          <LibrarySettings
            account={library?.activeUser}
            desktop={desktop}
            key={game?.appId ?? "home"}
            theme={theme}
            runner={library?.runner}
            notify={state.notify}
            session={state.session}
            showRedists={showRedists}
            onChange={setShowRedists}
          />
        </Stack>
      </Flex>

      <Flex
        as="main"
        aria-busy={loading}
        minW="0"
        flex="1"
        direction="column"
        gap="4"
        position="relative"
        isolation="isolate"
        overflow={manager ? "hidden" : "clip"}
        px={game ? "0" : { base: "4", lg: "8" }}
        css={{
          "--page-y": { base: "1rem", lg: "1.5rem" },
          "--dlo-dots": dots,
        }}
        py={game ? "0" : "var(--page-y)"}
      >
        <Box
          aria-hidden
          position="fixed"
          insetInlineStart={sidebarWidth}
          insetInlineEnd="0"
          top="var(--page-top)"
          bottom="0"
          overflow="hidden"
          background="var(--dlo-backdrop)"
          zIndex="-1"
          pointerEvents="none"
        >
          <Box
            position="absolute"
            insetX="-10%"
            top="-22%"
            h="66%"
            filter="blur(40px)"
            opacity={loading ? 0 : 0.55}
          >
            <Backdrop src={artwork} />
          </Box>
          <Box
            position="absolute"
            inset="0"
            background="var(--dlo-backdrop-fade)"
          />
          <Box position="absolute" inset="0" background="var(--dlo-dots)" />
        </Box>
        {loading ? (
          <Center flex="1">
            <Spinner
              role="status"
              aria-label="Loading"
              size="lg"
              color="brand.solid"
              animationDuration="500ms"
              _motionReduce={{ animation: "none" }}
            />
          </Center>
        ) : manager === "recipeStore" || manager === "recipeStores" ? (
          <RecipeStore key={manager} state={state} />
        ) : manager ? (
          <Management key={manager} state={state} collection={manager} />
        ) : game ? (
          <Editor
            key={game.appId}
            state={state}
            art={art}
            dots={dots}
            running={running !== undefined}
            onRun={() => run(game)}
            runError={error}
          />
        ) : (
          <>
            <PageHeader direction="column" align="stretch" gap="4">
              <HStack minH="10" gap="3">
                <Heading
                  as="h1"
                  fontFamily="inherit"
                  fontSize="30px"
                  lineHeight="36px"
                  fontWeight="semibold"
                  letterSpacing="-0.75px"
                >
                  {steamOnly ? steamLabel : "All apps"}
                </Heading>
                <Badge bg="bg.indicator" color="fg" size="lg">
                  {visible.length}
                </Badge>
                <Button
                  ms="auto"
                  rounded="4px"
                  ref={refreshButton}
                  disabled={locked}
                  onClick={refresh}
                >
                  <RefreshCw /> Refresh library
                </Button>
              </HStack>
              <HStack gap="3" color="fg">
                <SearchField
                  shortcut
                  label="Search apps by name or ID"
                  placeholder="Search apps"
                  rounded="4px"
                  spellCheck={false}
                  value={query}
                  update={setQuery}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      visible.length &&
                      !disabled &&
                      !e.nativeEvent.isComposing
                    )
                      open(visible[0])
                    if (e.key === "ArrowDown") {
                      e.preventDefault()
                      results.current?.querySelector("button")?.focus()
                    }
                  }}
                />
                <DesktopSelect
                  label="Sort apps"
                  icon={<ArrowDownWideNarrow size={16} />}
                  width="153px"
                  value={sort}
                  onChange={setSort}
                  items={[
                    { value: "recent", label: "Last played" },
                    { value: "name", label: "Name" },
                  ]}
                />
                <Flex role="group" aria-label="View" layerStyle="viewSelector">
                  {(
                    [
                      ["Grid", LayoutGrid],
                      ["List", List],
                    ] as const
                  ).map(([name, Icon], i) => (
                    <IconButton
                      key={name}
                      aria-label={name + " view"}
                      aria-pressed={list === (i === 1)}
                      onClick={() => setList(i === 1)}
                      boxSize="8"
                      minW="8"
                      size="sm"
                      variant="ghost"
                      color="fg.muted"
                      _pressed={{
                        bg: "bg.emphasized",
                        color: "brand.emphasis",
                      }}
                      _hover={{ bg: "bg.active" }}
                    >
                      <Icon />
                    </IconButton>
                  ))}
                </Flex>
              </HStack>
            </PageHeader>
            {library?.runner?.warning && (
              <Alert.Root status="warning" role="alert">
                <Alert.Description>{library.runner.warning}</Alert.Description>
              </Alert.Root>
            )}
            {library?.shortcutWarning && !steamOnly && (
              <Alert.Root status="warning" role="alert">
                <Alert.Description>{library.shortcutWarning}</Alert.Description>
              </Alert.Root>
            )}
            {error && (
              <ErrorBanner message={error}>
                <IconButton
                  aria-label="Dismiss error"
                  size="xs"
                  variant="ghost"
                  onClick={() => setError(undefined)}
                >
                  <X />
                </IconButton>
              </ErrorBanner>
            )}
            {visible.length ? (
              <Grid
                ref={results}
                data-page-content=""
                gap={list ? "2" : "4"}
                alignContent="start"
                autoRows={list ? "60px" : "max-content"}
                templateColumns={
                  list
                    ? "minmax(0, 1fr)"
                    : {
                        base: "repeat(auto-fill, minmax(222px, 1fr))",
                        xl: "repeat(4, minmax(0, 1fr))",
                        "2xl": "repeat(5, minmax(0, 1fr))",
                      }
                }
              >
                {visible.map((app) => (
                  <AppCard
                    key={app.appId}
                    app={app}
                    count={
                      counts.get(app.appId) ??
                      Number(!!app.launchOptions.trim())
                    }
                    list={list}
                    now={now}
                    disabled={disabled}
                    runningId={running}
                    onEdit={() => open(app)}
                    onRun={() => void run(app)}
                  />
                ))}
              </Grid>
            ) : (
              <Center flex="1" color="fg.muted">
                {libraryError ? (
                  <Button ms="auto" onClick={refresh}>
                    Try again
                  </Button>
                ) : (
                  <StateMessage>
                    {query.trim()
                      ? "No apps match this search."
                      : "No installed apps found"}
                  </StateMessage>
                )}
              </Center>
            )}
          </>
        )}
      </Flex>
    </Flex>
  )
}
