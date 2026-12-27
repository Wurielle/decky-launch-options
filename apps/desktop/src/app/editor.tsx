import {
  Alert,
  Badge,
  Box,
  Button,
  createListCollection,
  Heading,
  HStack,
  IconButton,
  Input,
  InputGroup,
  Menu,
  NativeSelect,
  Portal,
  Select,
  Stack,
  Text,
  Spinner,
} from "@chakra-ui/react"
import { useMachine } from "@zag-js/react"
import {
  appLaunchOptionsMachine,
  connectAppLaunchOptions,
  backupsMachine,
  connectBackups,
} from "launch-options-core/machines"
import {
  Activity,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  EllipsisVertical,
  FolderOpen,
  Globe,
  Layers,
  Monitor,
  Play,
  Plus,
  Search,
  SlidersHorizontal,
  Terminal,
} from "lucide-react"
import {
  memo,
  type MouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { SiSteam } from "react-icons/si"
import { OptionDialog, Modal, Confirmation, Toggle } from "./option-dialog"
import { CurrentCommandContent } from "./current-command-content"
import type { DesktopCore } from "./desktop-core"
import { openAppFolder } from "./steam"
import type { LibraryState } from "./use-library"
import styles from "./editor.module.css"

type Api = ReturnType<typeof connectAppLaunchOptions>
type Row = Api["localItems"][number]
type OptionNode = { row: Row; children: OptionNode[] }

// Named groups always have nonempty IDs. Keep this desktop-only view out of
// the core's group namespace, even when a user has a group named "Active".
const activeViewId = ""
function useDesktopTabs(api: Api): Api {
  const [showActive, setShowActive] = useState(false)
  return {
    ...api,
    activeTab: showActive ? activeViewId : api.activeTab,
    tabCounts: {
      ...api.tabCounts,
      // The core partitions active IDs by source tab and counts Original in Local.
      [activeViewId]: Object.values(api.tabCounts).reduce(
        (sum, n) => sum + n,
        0,
      ),
    },
    selectTab(id) {
      setShowActive(id === activeViewId)
      if (id !== activeViewId) api.selectTab(id)
    },
  }
}

// Use the core's sorted depths. When a parent is filtered out, promote its
// matching descendants instead of attaching them to an unrelated sibling.
function optionTree(items: Row[], matches: (row: Row) => boolean) {
  const roots: OptionNode[] = []
  const parents: OptionNode[] = []
  for (const row of items) {
    while (
      parents.length &&
      parents[parents.length - 1].row.indentLevel >= row.indentLevel
    )
      parents.pop()
    if (!matches(row)) continue
    const node: OptionNode = { row, children: [] }
    const siblings = parents[parents.length - 1]?.children ?? roots
    siblings.push(node)
    parents.push(node)
  }
  return roots
}

const commandPreference = "dlo.desktop.currentCommandExpanded"
function commandExpanded() {
  try {
    return localStorage.getItem(commandPreference) === "true"
  } catch {
    return false
  }
}

const field = {
  bg: "#0d1928",
  borderColor: "#40566d",
  rounded: "6px",
  _placeholder: { color: "#adbed0" },
}
const card = {
  bg: "#1a293b",
  rounded: "8px",
  border: "1px solid #ffffff17",
  px: "4",
  py: "2",
}
const muted = "#b2c5d8"

type EditorProps = {
  state: LibraryState
  art: string
  dots: string
  running: boolean
  onRun: () => void
  runError?: string
}

function SearchField({
  label,
  value,
  update,
  id,
}: {
  label: string
  value: string
  update: (value: string) => void
  id?: string
}) {
  return (
    <InputGroup
      flex="1"
      minW="0"
      startElement={<Search size={16} color={muted} />}
    >
      <Input
        {...field}
        type="search"
        autoComplete="off"
        id={id}
        placeholder={label}
        aria-label={label}
        value={value}
        onChange={(event) => update(event.target.value)}
      />
    </InputGroup>
  )
}

const pageInsets = {
  "--page-x": { base: "0.75rem", lg: "1.25rem", xl: "1.5rem" },
  "--page-y": { base: "0.75rem", md: "1.25rem" },
}

export function Editor(props: EditorProps) {
  const { session, notice, operation, back, reload } = props.state
  if (!session)
    return (
      <HStack css={pageInsets} px="var(--page-x)" py="var(--page-y)">
        <Button onClick={() => back()}>
          <ArrowLeft />
          Back to apps
        </Button>
        {operation !== "idle" ? (
          <Spinner />
        ) : (
          <>
            <Text role="alert">{notice}</Text>
            <Button onClick={reload}>Reload</Button>
          </>
        )}
      </HStack>
    )
  return <Details {...props} session={session} />
}
function Details(props: EditorProps & { session: DesktopCore }) {
  const { session, state, runError } = props
  const { settings, preferences, store, platform, sync, appId, onNotify } =
    session
  const service = useMachine(appLaunchOptionsMachine, {
    settings,
    preferences,
    store,
    platform,
    sync,
    appId,
    onNotify,
    loadSettings: false,
  })
  const api = useDesktopTabs(connectAppLaunchOptions(service))
  const { activeTab, pendingConfirmation: prompt } = api
  const group = api.groups.find((name) => api.groupTabId(name) === activeTab)
  const [query, setQuery] = useState("")
  const [folderError, setFolderError] = useState<string>()
  const [edit, setEdit] = useState<{ id?: string }>()
  const editOption = useCallback((id: string) => setEdit({ id }), [])
  const [rename, setRename] = useState<{ group: string; value: string }>()
  const renameGroup = useCallback(
    (name: string) => setRename({ group: name, value: name }),
    [],
  )
  const [expanded, setExpanded] = useState(commandExpanded)
  const page = useRef<HTMLDivElement>(null)
  const commandPanel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const scroller = page.current
    const panel = commandPanel.current
    if (!scroller || !panel) return

    // Remember the user's position before a resize changes the scroll range.
    let atEnd = false
    const trackEnd = () => {
      atEnd =
        scroller.scrollTop > 0 &&
        scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 1
    }
    const measure = () => {
      scroller.style.setProperty(
        "--command-height",
        `${panel.getBoundingClientRect().height}px`,
      )
      if (atEnd)
        scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight
      else if (scroller.contains(document.activeElement))
        document.activeElement?.scrollIntoView?.({ block: "nearest" })
    }
    scroller.addEventListener("scroll", trackEnd)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller, { box: "border-box" })
    observer.observe(panel, { box: "border-box" })
    return () => {
      scroller.removeEventListener("scroll", trackEnd)
      observer.disconnect()
    }
  }, [activeTab])
  function toggleCommand() {
    setExpanded(!expanded)
    try {
      localStorage.setItem(commandPreference, String(!expanded))
    } catch {
      // The disclosure still works if browser storage is unavailable.
    }
  }
  const disabled = !state.editable || api.readOnly || api.state !== "ready"
  useEffect(() => setQuery(""), [activeTab])
  const term = query.trim().toLowerCase()
  const matches = (value: string) => value.toLowerCase().includes(term)
  const activeOnly = activeTab === activeViewId && !term
  const acrossGroups = activeOnly || !!term
  const includeRow = (row: Row) =>
    term
      ? matches(row.displayName) || matches(row.launchOption.name)
      : !activeOnly || row.isActive
  const ungrouped = { local: api.localItems, global: api.globalItems }
  const sectionGroups = acrossGroups
    ? ["", ...api.groups]
    : group
      ? [group]
      : null
  const originalField = (term
    ? matches("Original launch options")
    : activeTab === "local" ||
      (activeOnly && !!api.originalLaunchOptions.trim())) && (
    <Stack {...card} gap="1" as="label" fontSize="sm" fontWeight="semibold">
      Original launch options
      <Input
        {...field}
        aria-label="Original launch options"
        size="sm"
        fontWeight="normal"
        fontFamily="mono"
        readOnly={disabled}
        value={api.originalLaunchOptions}
        onChange={(event) => api.setOriginalLaunchOptions(event.target.value)}
      />
    </Stack>
  )
  function renderTree(nodes: OptionNode[], groupName?: string) {
    return (
      <ul key={groupName} className={styles.tree}>
        {nodes.map(({ row, children }) => (
          <li
            key={
              row.launchOption.valueId
                ? "value:" + row.launchOption.valueId
                : "option:" + row.launchOption.id
            }
          >
            <div className={styles.content}>
              <OptionRow
                row={row}
                catalog={settings.store.state.launchOptions}
                showGroup={acrossGroups}
                showFullName={acrossGroups && groupName !== undefined}
                api={api}
                disabled={disabled}
                onEdit={editOption}
              />
            </div>
            {children.length > 0 && renderTree(children)}
          </li>
        ))}
      </ul>
    )
  }
  const error = state.notice || runError
  return (
    <>
      <Box
        flex="1"
        minH="0"
        className={styles.details}
        css={{
          ...pageInsets,
          "--panel-width": { base: "218px", md: "255px", xl: "304px" },
          "--panel-gap": { base: "0.75rem", lg: "1.25rem" },
        }}
      >
        <AppPanel
          {...props}
          api={api}
          disabled={disabled}
          onFolderError={setFolderError}
          onRenameGroup={renameGroup}
        />
        <Box
          key={activeTab}
          ref={page}
          position="absolute"
          inset="0"
          px="inherit"
          overflowY="auto"
          className={styles.page}
          data-command={activeTab === "__advanced" ? undefined : ""}
          onFocus={(event) => {
            if (event.target.matches(":focus-visible"))
              event.target.scrollIntoView?.({ block: "nearest" })
          }}
        >
          <Stack gap="6" maxW="720px" pb="var(--clearance, 0px)">
            {folderError && (
              <Alert.Root status="error" role="alert">
                <Alert.Description overflowWrap="anywhere">
                  {folderError}
                </Alert.Description>
                <Button size="xs" onClick={() => setFolderError(undefined)}>
                  Dismiss
                </Button>
              </Alert.Root>
            )}
            {error && (
              <Alert.Root status="error" role="alert">
                <Alert.Description overflowWrap="anywhere">
                  {error}
                </Alert.Description>
                {state.notice && (
                  <Button size="xs" onClick={state.reload}>
                    Reload
                  </Button>
                )}
              </Alert.Root>
            )}
            {!state.editable && (
              <Alert.Root status="warning">
                <Alert.Description>
                  {state.library?.ipcStatus}
                </Alert.Description>
              </Alert.Root>
            )}
            {activeTab === "__advanced" ? (
              <Advanced api={api} session={session} disabled={disabled} />
            ) : (
              <>
                <HStack gap="3">
                  <SearchField
                    id="game-search"
                    label="Search launch options"
                    value={query}
                    update={setQuery}
                  />
                  <Button
                    bg="#219ffc"
                    color="#071e33"
                    _hover={{ bg: "#53b6ff" }}
                    disabled={disabled}
                    onClick={() => setEdit({})}
                    aria-label="Add launch option"
                  >
                    <Plus />
                    <Box as="span" hideBelow="md">
                      Add launch option
                    </Box>
                  </Button>
                </HStack>
                <Stack gap="2">
                  {api.showInactiveAutoManageWarning && (
                    <Alert.Root status="warning">
                      <Alert.Description>
                        {api.scopeLabel} is disabled for this app.
                      </Alert.Description>
                    </Alert.Root>
                  )}
                  {sectionGroups ? (
                    <Stack gap="6" flexShrink="0">
                      {api.groupSectionOrder.map((scope) => {
                        // Each group owns its hierarchy, sort order and dropdown IDs.
                        const trees = sectionGroups.flatMap((name) => {
                          const items = name
                            ? api.groupedItems[name]
                            : ungrouped
                          const nodes = optionTree(items[scope], includeRow)
                          return nodes.length ? [renderTree(nodes, name)] : []
                        })
                        const original = scope === "local" && originalField
                        if (!trees.length && !original) return null
                        return (
                          <Stack as="section" gap="2" key={scope}>
                            <Heading size="sm">
                              {scope === "local" ? "Local" : "Global"}
                            </Heading>
                            {original}
                            {trees}
                          </Stack>
                        )
                      })}
                    </Stack>
                  ) : (
                    <>
                      {originalField}
                      {renderTree(
                        optionTree(
                          activeTab === "local"
                            ? api.localItems
                            : api.globalItems,
                          includeRow,
                        ),
                      )}
                    </>
                  )}
                </Stack>
              </>
            )}
          </Stack>
        </Box>
        {activeTab !== "__advanced" && (
          <Box
            {...card}
            ref={commandPanel}
            className={styles.command}
            px="1"
            py="0"
            bg="#122335"
          >
            <Button
              variant="ghost"
              w="full"
              justifyContent="start"
              color="#cbddeb"
              flexShrink="0"
              aria-expanded={expanded}
              onClick={toggleCommand}
            >
              <Terminal color="#77caff" />
              Current launch command
              <Box ms="auto">{expanded ? <ChevronUp /> : <ChevronDown />}</Box>
            </Button>
            {expanded && (
              <CurrentCommandContent
                command={session.previewCommand()}
                className={styles.commandText}
              />
            )}
          </Box>
        )}
      </Box>
      {edit && (
        <OptionDialog
          session={session}
          id={edit.id}
          global={activeTab === "global"}
          group={group}
          close={() => setEdit(undefined)}
        />
      )}
      {rename && (
        <Modal
          title="Edit group"
          close={() => setRename(undefined)}
          actions={
            <Button
              disabled={disabled}
              onClick={() => {
                api.renameGroup(rename.group, rename.value)
                setRename(undefined)
              }}
            >
              Save
            </Button>
          }
        >
          <Input
            aria-label="Group"
            value={rename.value}
            onChange={(event) =>
              setRename({ ...rename, value: event.target.value })
            }
          />
        </Modal>
      )}
      {prompt &&
        (prompt.type === "renameGroup" ? (
          <Confirmation api={api} title="Edit group" action="Save">
            {prompt.nextGroup
              ? `Move all launch options from "${prompt.group}" to "${prompt.nextGroup}"?`
              : `Ungroup all launch options in "${prompt.group}"?`}
          </Confirmation>
        ) : (
          <Confirmation
            api={api}
            action={prompt.type === "deleteOption" ? "Confirm" : "Delete"}
            title={
              prompt.type === "deleteOption"
                ? "Remove launch option"
                : prompt.type === "deleteGroup"
                  ? "Delete group"
                  : "Delete original launch options backups"
            }
          >
            {prompt.type === "deleteGroup"
              ? "Delete all " +
                prompt.ids.length +
                ' launch options in "' +
                prompt.group +
                '"?'
              : prompt.type === "deleteOption"
                ? prompt.valueId
                  ? "Remove all " + prompt.ids.length + " values?"
                  : 'Remove "' + (prompt.name || "Unnamed") + '"?'
                : "Delete all original launch options backups for this app?"}
          </Confirmation>
        ))}
    </>
  )
}
function AppPanel({
  state,
  art,
  dots,
  running,
  onRun,
  onFolderError,
  onRenameGroup,
  disabled,
  api,
}: EditorProps & {
  api: Api
  disabled: boolean
  onFolderError: (message?: string) => void
  onRenameGroup: (name: string) => void
}) {
  const panelGap = "2"
  const { game, locked } = state
  const group = api.activeTab
  const advanced = group === "__advanced"
  // The machine actions capture the immutable catalog, not checked values.
  const groups = useMemo(
    () =>
      [
        { name: "Active", id: activeViewId, Icon: Activity },
        { name: "Local", id: "local", Icon: Monitor },
        { name: "Global", id: "global", Icon: Globe },
        ...api.groups.map((name) => ({
          name,
          id: api.groupTabId(name),
          Icon: Layers,
        })),
      ].map(({ name, id, Icon }) => ({
        name,
        id,
        Icon,
        select: () => api.selectTab(id),
        remove:
          id === activeViewId || id === "local" || id === "global"
            ? undefined
            : () => api.requestDeleteGroup(name),
      })),
    [state.session, state.session?.settings.store.state.launchOptions],
  )
  const [groupsQuery, setGroupsQuery] = useState("")
  const [openingFolder, setOpeningFolder] = useState(false)
  async function openFolder() {
    if (!game || openingFolder) return
    onFolderError()
    setOpeningFolder(true)
    try {
      await openAppFolder(game.appId)
    } catch (reason) {
      onFolderError(`Could not open the folder for ${game.name}. ${reason}`)
    } finally {
      setOpeningFolder(false)
    }
  }
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    back.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    setGroupsQuery("")
  }, [group])
  if (!game) return null
  const matches = groups.filter(({ name }) =>
    name.toLowerCase().includes(groupsQuery.trim().toLowerCase()),
  )
  return (
    <Stack
      position="absolute"
      insetInlineStart="var(--page-x)"
      insetY="var(--page-y)"
      w="var(--panel-width)"
      zIndex="1"
      bg="#121f2f"
      rounded="12px"
      border="1px solid #ffffff17"
      overflow="hidden"
      gap={panelGap}
    >
      <HStack
        position="relative"
        isolation="isolate"
        minH={{ base: "72px", md: "84px" }}
        px="3"
        gap="3"
      >
        <Box
          position="absolute"
          insetY="0"
          right="0"
          w="53%"
          zIndex="-1"
          background={`linear-gradient(90deg,#121f2f 0%, #121f2fa6 35%,transparent), linear-gradient(transparent 40%,#121f2f), ${dots}, ${art} center / cover`}
        />
        <IconButton
          ref={back}
          aria-label="Back to apps"
          title="Back to apps"
          size="sm"
          bg="#1a2b41"
          color="white"
          border="1px solid #40566d"
          disabled={locked}
          onClick={() => state.back()}
        >
          <ArrowLeft />
        </IconButton>
        <Box minW="0" flex="1" textShadow="0 1px 5px #071323">
          <Heading
            as="h1"
            title={game.name}
            truncate
            fontFamily="inherit"
            fontSize={{ base: "lg", xl: "22px" }}
            letterSpacing="-0.6px"
          >
            {game.name}
          </Heading>
          <HStack gap="1.5" color="#e1ebf5" fontSize={{ base: "xs", xl: "sm" }}>
            <SiSteam />
            <span>Steam</span>
            <span>·</span>
            <span>
              <Box as="span" hideBelow="md">
                App ID{" "}
              </Box>
              {game.appId}
            </span>
          </HStack>
        </Box>
      </HStack>
      <Stack px="3" pb="3" flex="1" minH="0" gap={panelGap}>
        <Button
          w="full"
          size="sm"
          bg="#1c3431"
          color="#a9e790"
          border="1px solid #446554"
          _hover={{ bg: "#295041" }}
          disabled={locked || running || !!state.libraryError}
          loading={running}
          title={"Run in Steam"}
          onClick={onRun}
        >
          <Play fill="currentColor" strokeWidth={0} /> Run
        </Button>
        <Button
          w="full"
          size="sm"
          bg="#1a2b41"
          color="#d1deeb"
          border="1px solid #40566d"
          _hover={{ bg: "#243d54" }}
          disabled={locked || openingFolder || !!state.libraryError}
          loading={openingFolder}
          onClick={openFolder}
        >
          <FolderOpen /> Open app folder
        </Button>
        <HStack>
          <SearchField
            label="Search groups"
            value={groupsQuery}
            update={setGroupsQuery}
          />
        </HStack>
        <Stack gap={panelGap} overflowY="auto" flex="1" minH="0">
          {matches.map(({ id, ...row }) => (
            <GroupRow
              key={id}
              {...row}
              count={api.tabCounts[id]}
              selected={group === id}
              disabled={disabled}
              onRenameGroup={onRenameGroup}
            />
          ))}
          {!matches.length && (
            <Text fontSize="sm" color={muted} p="2">
              No matching groups
            </Text>
          )}
        </Stack>
        <Box borderTop="1px solid #2a4057" pt={panelGap}>
          <Button
            w="full"
            justifyContent="start"
            variant="ghost"
            color="#d1deeb"
            aria-pressed={advanced}
            _pressed={{ bg: "#1c4262" }}
            onClick={() => api.selectTab("__advanced")}
          >
            <SlidersHorizontal />
            Advanced
          </Button>
        </Box>
      </Stack>
    </Stack>
  )
}
const GroupRow = memo(function GroupRow({
  name,
  Icon,
  select,
  remove,
  count,
  selected,
  disabled,
  onRenameGroup,
}: {
  name: string
  Icon: typeof Monitor
  select: () => void
  remove?: () => void
  count: number
  selected: boolean
  disabled: boolean
  onRenameGroup: (name: string) => void
}) {
  return (
    <HStack
      flexShrink="0"
      gap="0"
      pe="1"
      h="44px"
      rounded="sm"
      bg={selected ? "#1c4262" : undefined}
      color={selected ? "#c8edff" : "#d1deeb"}
      _hover={{ bg: "#243d54" }}
    >
      <Button
        flex="1"
        minW="0"
        h="full"
        justifyContent="start"
        ps="3"
        pe="1"
        gap="3"
        color="inherit"
        variant="plain"
        aria-pressed={selected}
        aria-label={
          remove && name === "Active" ? `Active group ${count}` : undefined
        }
        title={name}
        onClick={select}
      >
        <Icon />
        <Text as="span" truncate>
          {name}
        </Text>
        <Badge ms="auto" bg="#ffffff13" color="inherit">
          {count}
        </Badge>
      </Button>
      {remove ? (
        <Actions
          label={`Group actions for ${name}`}
          disabled={disabled}
          items={{ Edit: () => onRenameGroup(name), Delete: remove }}
        />
      ) : (
        <Box aria-hidden="true" w="8" flexShrink="0" />
      )}
    </HStack>
  )
})

function Actions({
  label,
  items,
  disabled,
}: {
  label: string
  items: Record<string, () => void>
  disabled: boolean
}) {
  return (
    <Menu.Root onSelect={({ value }) => items[value]()}>
      <Menu.Trigger asChild>
        <IconButton
          variant="ghost"
          size="xs"
          color={muted}
          aria-label={label}
          disabled={disabled}
        >
          <EllipsisVertical />
        </IconButton>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content>
            {Object.keys(items).map((key) => (
              <Menu.Item
                key={key}
                value={key}
                color={
                  key === "Remove" || key.startsWith("Delete")
                    ? "fg.error"
                    : undefined
                }
              >
                {key}
              </Menu.Item>
            ))}
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  )
}
// Extend the real control's pointer target without another tab stop. Direct
// control clicks (including the switch label) and portalled menus handle
// their own events. A drag across the command should still select its text.
function activateOption(event: MouseEvent<HTMLDivElement>) {
  const { currentTarget: card, target } = event
  if (
    event.defaultPrevented ||
    !(target instanceof Element) ||
    !card.contains(target) ||
    target.closest("button, label, input, select")
  )
    return
  const selection = window.getSelection()
  if (
    selection &&
    !selection.isCollapsed &&
    selection.getRangeAt(0).intersectsNode(card)
  )
    return
  const control = card.querySelector<HTMLElement>(
    'input[type="checkbox"], select, button[role="combobox"]',
  )
  if (!control) return
  control.focus({ preventScroll: true })
  if (control instanceof HTMLSelectElement) control.showPicker()
  else control.click()
}

// WebKitGTK lacks select.showPicker(), and a synthetic click only focuses
// a native select there. Use the same accessible trigger for field and card.
function OptionPicker({
  row,
  label,
  disabled,
  select,
}: {
  row: Row
  label: string
  disabled: boolean
  select: (id: string) => void
}) {
  const items = row.choices.map((option) => ({
    value: option.id,
    label: option.valueName || option.on || option.name,
  }))
  const root = { w: "min(44%,174px)", size: "sm", disabled } as const
  const field = { "aria-label": label, rounded: "md", borderColor: "#53697f" }
  if (typeof HTMLSelectElement.prototype.showPicker === "function")
    return (
      <NativeSelect.Root {...root}>
        <NativeSelect.Field
          {...field}
          value={row.selectedId ?? ""}
          onChange={(event) => select(event.target.value)}
        >
          {!row.selectedId && (
            <option value="" disabled>
              None
            </option>
          )}
          {items.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
    )
  return (
    <Select.Root
      {...root}
      minW="0"
      collection={createListCollection({ items })}
      value={row.selectedId ? [row.selectedId] : []}
      onValueChange={({ value }) => {
        if (value[0]) select(value[0])
      }}
      positioning={{ placement: "bottom-end", sameWidth: false }}
      lazyMount
      unmountOnExit
    >
      <Select.Trigger {...field} gap="2">
        <Select.ValueText truncate placeholder="None" />
        <Select.Indicator flexShrink="0" boxSize="4" />
      </Select.Trigger>
      <Portal>
        <Select.Positioner>
          <Select.Content
            aria-label={label}
            minW="var(--reference-width)"
            maxW="min(420px, 90vw)"
            maxH="min(24rem, var(--available-height))"
          >
            {items.map((item) => (
              <Select.Item key={item.value} item={item}>
                <Select.ItemText overflowWrap="anywhere">
                  {item.label}
                </Select.ItemText>
                <Select.ItemIndicator />
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Positioner>
      </Portal>
    </Select.Root>
  )
}

// The core rebuilds row objects and actions on each snapshot. Its actions
// capture the immutable catalog, including choices outside the visible group.
// Refresh every row when that catalog changes, otherwise only affected rows.
const OptionRow = memo(
  OptionRowView,
  (a, b) =>
    a.catalog === b.catalog &&
    a.api.showCommands === b.api.showCommands &&
    a.showGroup === b.showGroup &&
    a.showFullName === b.showFullName &&
    a.disabled === b.disabled &&
    a.onEdit === b.onEdit &&
    a.row.launchOption === b.row.launchOption &&
    a.row.displayName === b.row.displayName &&
    a.row.selectedOption === b.row.selectedOption &&
    a.row.actionTargetId === b.row.actionTargetId &&
    a.row.command === b.row.command &&
    a.row.isChecked === b.row.isChecked &&
    a.row.isActive === b.row.isActive,
)
function OptionRowView({
  row,
  showGroup,
  showFullName,
  api,
  disabled,
  onEdit,
}: {
  row: Row
  catalog: Row["launchOption"][]
  showGroup: boolean
  showFullName: boolean
  api: Api
  disabled: boolean
  onEdit: (id: string) => void
}) {
  const {
    launchOption: item,
    selectedOption,
    actionTargetId: id,
    displayName,
    isChecked,
  } = row
  const label = showFullName ? item.name : displayName
  const { command, isActive } = row
  const on = item.on.trim()
  const off = item.off.trim()
  const active = "#87caff"
  return (
    <HStack
      {...card}
      minH="44px"
      gap="1"
      pe="1.5"
      role="group"
      cursor={disabled ? undefined : "pointer"}
      onClick={disabled ? undefined : activateOption}
      data-checked={isActive ? "" : undefined}
      _checked={{ bg: "#1c3b56" }}
    >
      <Box flex="1" minW="0" overflowWrap="anywhere">
        <Text fontWeight="semibold" fontSize="sm">
          {label !== displayName && (
            <Box as="span" color={muted}>
              {label.slice(0, label.lastIndexOf(displayName))}
            </Box>
          )}
          {displayName}
          {showGroup && item.group && (
            <Box
              as="span"
              ms="2"
              fontSize="xs"
              fontWeight="normal"
              color={muted}
            >
              {item.group}
            </Box>
          )}
        </Text>
        {api.showCommands && (
          <Text fontFamily="mono" fontSize="xs" color={muted}>
            {item.valueId ? (
              command ? (
                <span style={{ color: active }}>ON: {command}</span>
              ) : (
                selectedOption?.valueName || selectedOption?.name || "None"
              )
            ) : (
              <>
                {on && (
                  <span style={{ color: isChecked ? active : undefined }}>
                    ON: {on}
                  </span>
                )}
                {on && off && " | "}
                {off && (
                  <span style={{ color: !isChecked ? active : undefined }}>
                    OFF: {off}
                  </span>
                )}
                {!off && !on && "None"}
              </>
            )}
          </Text>
        )}
      </Box>
      {item.valueId ? (
        <OptionPicker
          row={row}
          label={label}
          disabled={disabled}
          select={(id) => api.selectValueId(item.valueId, id)}
        />
      ) : (
        <Toggle
          label={label}
          hiddenLabel
          checked={isChecked}
          disabled={disabled}
          change={(checked) => api.toggleOption(item.id, checked)}
        />
      )}
      <Actions
        label={label + " actions"}
        disabled={disabled}
        items={{
          Edit: () => {
            if (api.canEditOption(id)) onEdit(id)
          },
          Duplicate: () => api.duplicateOption(id),
          Remove: () => api.requestDeleteOption(id),
        }}
      />
    </HStack>
  )
}
function Advanced({
  session,
  api,
  disabled,
}: {
  session: DesktopCore
  api: Api
  disabled: boolean
}) {
  const [backups, setBackups] = useState(false)
  return (
    <Stack gap="3">
      <Stack {...card} py="4">
        <Toggle
          label={'Disable "Auto-manage Launch Options" for this app'}
          checked={api.disableAutoManage}
          disabled={disabled}
          change={api.setDisableAutoManage}
        />
      </Stack>
      {(api.showRevert || api.showReset) && (
        <Stack {...card} py="4" fontSize="sm" overflowWrap="anywhere">
          <Text fontWeight="semibold">
            {api.showRevert
              ? "Revert app launch options to original value"
              : "Reset app launch options to empty value"}
          </Text>
          <Text>Current: {api.currentCommand || "(empty)"}</Text>
          <Text>Original: {api.originalLaunchOptions || "(empty)"}</Text>
          <Button
            size="sm"
            alignSelf="end"
            disabled={disabled || !api.canManuallyChange}
            onClick={api.showRevert ? api.revert : api.reset}
          >
            {api.showRevert ? "Revert" : "Reset"}
          </Button>
        </Stack>
      )}
      <HStack {...card} justify="space-between">
        <Text fontSize="sm" fontWeight="semibold">
          Original launch options backups
        </Text>
        <Actions
          label="Backups actions"
          disabled={disabled}
          items={{
            Show: () => setBackups(true),
            "Delete all": api.requestDeleteAllBackups,
          }}
        />
      </HStack>
      {backups && <Backups session={session} close={() => setBackups(false)} />}
    </Stack>
  )
}
function Backups({
  session,
  close,
}: {
  session: DesktopCore
  close: () => void
}) {
  const service = useMachine(backupsMachine, {
    settings: session.settings,
    platform: session.platform,
    profileKey: session.appId,
    capabilities: session.store.capabilities,
    onNotify: session.onNotify,
    onRestored: close,
  })
  const api = connectBackups(service)
  const prompt = api.pendingConfirmation
  return (
    <Modal title="Original launch options backups" close={close}>
      {api.backups.map((row) => (
        <Stack key={row.id}>
          <Text>{new Date(row.date).toLocaleString()}</Text>
          <Text overflowWrap="anywhere" fontFamily="mono">
            {row.command}
          </Text>
          <HStack>
            <Button size="sm" onClick={() => api.restore(row.id)}>
              Restore
            </Button>
            <Button size="sm" onClick={() => api.requestDelete(row.id)}>
              Delete
            </Button>
          </HStack>
        </Stack>
      ))}
      {!api.backups.length && <Text>No backups</Text>}
      {prompt && (
        <Confirmation title={prompt.title} api={api}>
          {prompt.description}
        </Confirmation>
      )}
    </Modal>
  )
}
