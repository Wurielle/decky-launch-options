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
  Input,
  InputGroup,
  Kbd,
  Portal,
  Spinner,
  Stack,
  Switch,
  Text,
} from "@chakra-ui/react"
import {
  ArrowDownWideNarrow,
  LayoutGrid,
  List,
  RefreshCw,
  Search,
  Settings,
  SquareTerminal,
  Terminal,
  X,
} from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { SiSteam } from "react-icons/si"
import {
  optionCounts,
  libraryPreferences,
  type DesktopCore,
} from "./desktop-core"
import { useStore } from "@tanstack/react-store"
import type { LaunchOptionSort } from "launch-options-core/adapters"
import { themeNames, useDesktopTheme } from "./theme"
import { DesktopSelect } from "./desktop-select"
import { Editor } from "./editor"
import { AppCard } from "./app-card"
import { Backdrop } from "./backdrop"
import {
  artworkUrl,
  runApp,
  type InstalledGame,
  type LibrarySnapshot,
} from "./steam"
import type { LibraryState } from "./use-library"

const dots =
  "radial-gradient(circle at .5px .5px, #ffffff29 .55px, transparent .6px) 0 0 / 2px 2px"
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
    color: "brand.solid",
    _icon: { color: "inherit" },
    fontWeight: "semibold",
  },
} as const
const field = {
  bg: "bg.control",
  borderColor: "border",
  borderRadius: "4px",
  fontSize: "sm",
  h: "40px",
}
const searchKey = {
  bg: "bg.indicator",
  color: "fg",
  fontFamily: "inherit",
  px: "1.5",
} as const

function LibrarySettings({
  theme,
  session,
  library,
  showRedists,
  onChange,
}: {
  theme: ReturnType<typeof useDesktopTheme>
  session?: DesktopCore
  library: LibrarySnapshot | undefined
  showRedists: boolean
  onChange: (show: boolean) => void
}) {
  const [fallback] = useState(libraryPreferences)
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
              <Stack gap="5">
                {failed && (
                  <Text role="alert" color="fg.error">
                    Unable to save preferences.
                  </Text>
                )}
                <DesktopSelect
                  inSettings
                  label="Theme"
                  items={themeNames.map((name) => ({
                    value: name,
                    label: name,
                  }))}
                  value={theme.name}
                  onChange={(value) => save(() => theme.select(value))}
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
                    ["steam", "Auto-manage Steam App Launch Options"],
                    ["useHierarchy", "Enable hierarchy display"],
                    ["showCommands", "Show commands"],
                  ] as const
                ).map(([key, label]) => (
                  <Switch.Root
                    key={key}
                    justifyContent="space-between"
                    checked={
                      key === "steam"
                        ? prefs.autoManageByScope.steam
                        : prefs[key]
                    }
                    onCheckedChange={({ checked }) =>
                      save(() =>
                        preferences.setState((state) => {
                          if (key === "steam")
                            state.autoManageByScope.steam = checked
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
                {library && (
                  <Stack gap="1" color="fg.muted" fontSize="sm">
                    <Text color="fg" fontWeight="semibold">
                      Steam
                    </Text>
                    <Text overflowWrap="anywhere">{library.steamPath}</Text>
                    <Text>{library.ipcStatus}</Text>
                  </Stack>
                )}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <Dialog.ActionTrigger asChild>
                <Button size="sm">Done</Button>
              </Dialog.ActionTrigger>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  )
}

export function AppsPage({ state }: { state: LibraryState }) {
  const { library, game, locked, libraryError, loading } = state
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
      game || !library
        ? new Map<number, number>()
        : optionCounts(library.activeUser, apps),
    [library, apps, game],
  )
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase()
    const filtered = apps.filter(
      (app) =>
        app.name.toLowerCase().includes(term) ||
        String(app.appId).includes(term),
    )
    if (sort === "name") filtered.sort((a, b) => a.name.localeCompare(b.name))
    if (sort === "size") filtered.sort((a, b) => b.sizeOnDisk - a.sizeOnDisk)
    return filtered
  }, [apps, query, sort])
  useEffect(() => {
    if (game || loading) return
    const timer = window.setInterval(() => setNow(Date.now()), 60000)
    if (results.current) results.current.scrollTop = scroll.current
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
    return () => window.clearInterval(timer)
  }, [game, loading])
  useEffect(() => {
    scroll.current = 0
    if (results.current) results.current.scrollTop = 0
  }, [query, sort, list, showRedists, steamOnly])

  // Keep the search, view and scroll position when returning from the editor.
  const backgroundApp = game ?? apps[0]
  const artwork = backgroundApp && artworkUrl(backgroundApp.appId)
  const art = artwork ? `url("${artwork}")` : "none"
  const disabled = locked || !!libraryError
  function refresh() {
    previous.current = "refresh"
    scroll.current = results.current?.scrollTop ?? 0
    setError(undefined)
    state.refresh()
  }
  function open(app: InstalledGame) {
    previous.current = app.appId
    scroll.current = results.current?.scrollTop ?? 0
    setError(undefined)
    state.select(app.appId)
  }
  useEffect(() => setError(undefined), [game?.appId])
  async function run(app: InstalledGame) {
    setRunning(app.appId)
    setError(undefined)
    try {
      if (game) await state.flush()
      await runApp(app.appId)
    } catch (reason) {
      setError(`Could not run ${app.name}. ${reason}`)
    } finally {
      setRunning(undefined)
    }
  }

  return (
    <Flex
      flex="1"
      minH="0"
      fontFamily="'Inter Variable', sans-serif"
      color="fg"
      bg="bg"
    >
      <Flex
        as="aside"
        position="relative"
        isolation="isolate"
        w={{ base: "208px", lg: "248px" }}
        flexShrink="0"
        direction="column"
        px="3"
        pt="7"
        pb="4"
        gap="4"
        overflowY="auto"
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
        <HStack minH="10" ps={{ base: "0", lg: "2" }} gap="2">
          <SquareTerminal size={28} color="var(--dlo-accent)" />
          <Text
            fontSize={{ base: "md", lg: "17px" }}
            whiteSpace="nowrap"
            fontWeight="semibold"
            letterSpacing="-0.45px"
          >
            Launch Options
          </Text>
        </HStack>
        <Stack as="nav" aria-label="Library" gap="1">
          <Text {...sectionLabel}>LIBRARY</Text>
          <Button
            {...navButton}
            aria-current={!steamOnly ? "page" : undefined}
            onClick={() => {
              if (game) return void state.back(() => setSteamOnly(false))
              setSteamOnly(false)
              setQuery("")
            }}
          >
            <LayoutGrid /> Apps
          </Button>
          <Button
            {...navButton}
            disabled={disabled || !apps.length || (!!game && !state.session)}
            onClick={() =>
              game
                ? document.getElementById("game-search")?.focus()
                : open(apps[0])
            }
          >
            <Terminal /> Launch options
          </Button>
        </Stack>
        <Stack as="nav" aria-label="Stores" gap="1" mt="4">
          <Text {...sectionLabel}>STORES</Text>
          <Button
            {...navButton}
            aria-current={steamOnly ? "page" : undefined}
            onClick={() =>
              game ? state.back(() => setSteamOnly(true)) : setSteamOnly(true)
            }
          >
            <SiSteam /> Steam{" "}
            <Text as="span" ms="auto" fontSize="xs">
              {apps.length}
            </Text>
          </Button>
        </Stack>
        <Stack mt="auto">
          <LibrarySettings
            key={game?.appId ?? "home"}
            theme={theme}
            session={state.session}
            library={library}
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
        overflow="hidden"
        px={game ? "0" : { base: "4", lg: "8" }}
        py={game ? "0" : { base: "4", lg: "6" }}
        background="var(--dlo-backdrop)"
      >
        <Box
          position="absolute"
          insetX="-10%"
          top="-22%"
          h="66%"
          zIndex="-3"
          filter="blur(40px)"
          opacity={loading ? 0 : 0.55}
          pointerEvents="none"
        >
          <Backdrop src={artwork} />
        </Box>
        <Box
          position="absolute"
          inset="0"
          zIndex="-2"
          background="var(--dlo-backdrop-fade)"
        />
        <Box position="absolute" inset="0" zIndex="-1" background={dots} />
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
            <HStack as="header" minH="10" gap="3">
              <Heading
                as="h1"
                fontFamily="inherit"
                fontSize="30px"
                lineHeight="36px"
                fontWeight="semibold"
                letterSpacing="-0.75px"
              >
                {steamOnly ? "Steam apps" : "All apps"}
              </Heading>
              <Badge bg="bg.indicator" color="fg" size="lg">
                {visible.length}
              </Badge>
              <Button
                size="sm"
                h="9"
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
              <InputGroup
                flex="1"
                minW="0"
                startElement={<Search size={16} color="var(--dlo-muted)" />}
                endElement={
                  !query && (
                    <HStack
                      as="span"
                      aria-hidden="true"
                      hideBelow="lg"
                      gap="1"
                      color="fg.muted"
                      fontSize="sm"
                      pointerEvents="none"
                    >
                      <Kbd {...searchKey}>Ctrl</Kbd>
                      <span>+</span>
                      <Kbd {...searchKey}>F</Kbd>
                    </HStack>
                  )
                }
              >
                <Input
                  id="game-search"
                  type="search"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="Search apps by name or ID"
                  aria-keyshortcuts="Control+f Meta+f"
                  placeholder="Search apps"
                  {...field}
                  pe={!query ? { lg: "6rem" } : undefined}
                  _placeholder={{ color: "fg.muted" }}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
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
              </InputGroup>
              <DesktopSelect
                label="Sort apps"
                icon={<ArrowDownWideNarrow size={16} />}
                width="153px"
                value={sort}
                onChange={setSort}
                items={[
                  { value: "recent", label: "Last played" },
                  { value: "name", label: "Name" },
                  { value: "size", label: "Size" },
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
                    _pressed={{ bg: "bg.emphasized", color: "brand.solid" }}
                    _hover={{ bg: "bg.active" }}
                  >
                    <Icon />
                  </IconButton>
                ))}
              </Flex>
            </HStack>
            {error && (
              <Alert.Root status="error" role="alert">
                <Alert.Description flex="1">{error}</Alert.Description>
                <IconButton
                  aria-label="Dismiss error"
                  size="xs"
                  variant="ghost"
                  onClick={() => setError(undefined)}
                >
                  <X />
                </IconButton>
              </Alert.Root>
            )}
            {visible.length ? (
              <Grid
                ref={results}
                // Leave room inside the scrollport for the outer card hover ring.
                p="1px"
                m="-1px"
                overflowY="auto"
                minH="0"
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
              <Center flex="1" textAlign="center" color="fg.muted">
                {libraryError ? (
                  <Button onClick={refresh}>Try again</Button>
                ) : query.trim() ? (
                  "No apps match this search."
                ) : (
                  "No installed apps found"
                )}
              </Center>
            )}
          </>
        )}
      </Flex>
    </Flex>
  )
}
