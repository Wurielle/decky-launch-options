import {
  Alert,
  Badge,
  Box,
  Button,
  chakra,
  Heading,
  HStack,
  IconButton,
  Input,
  Stack,
  Text,
  Textarea,
} from "@chakra-ui/react"
import { useMachine } from "@zag-js/react"
import {
  activeViewId,
  hiddenViewId,
  appLaunchOptionsMachine,
  connectAppLaunchOptions,
  backupsMachine,
  connectBackups,
} from "launch-options-core/machines"
import { createLaunchOptionActions } from "launch-options-core/settings/launch-option-actions"
import {
  Activity,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  FolderOpen,
  EyeOff,
  Globe,
  Layers,
  Monitor,
  Play,
  Plus,
  SlidersHorizontal,
  ListChecks,
  Terminal,
} from "lucide-react"
import {
  memo,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { SiSteam } from "react-icons/si"
import { OptionDialog, Modal, Confirmation, Toggle } from "./option-dialog"
import { ErrorBanner, StateMessage } from "./state-message"
import { AppPresets } from "./store/presets"
import { quickSelectChoices } from "launch-options-core/machines/launch-option-editor"
import { DesktopSelect, EditableChoice } from "./desktop-select"
import { DesktopTooltip } from "./desktop-tooltip"
import { Actions } from "./actions"
import { PageHeader } from "./page-header"
import { SearchField } from "./search-field"
import { detailsSectionTitle } from "./theme"
import { CurrentCommandContent } from "./current-command-content"
import { autoManageLabel, type DesktopCore } from "./desktop-core"
import { appSourceLabel, openAppFolder } from "./steam"
import type { LibraryState } from "./use-library"
import styles from "./editor.module.css"

type Api = ReturnType<typeof connectAppLaunchOptions>
type Row = Api["localItems"][number]
type OptionNode = { row: Row; children: OptionNode[] }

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
  bg: "bg.control",
  borderColor: "border",
  rounded: "6px",
  _placeholder: { color: "fg.muted" },
}
const optionGap = "2"
const card = {
  bg: "bg.muted",
  rounded: "8px",
  border: "1px solid var(--dlo-border)",
  px: "4",
  py: "2",
}
const muted = "var(--dlo-muted)"

type EditorProps = {
  state: LibraryState
  art: string
  dots: string
  running: boolean
  onRun: () => void
  runError?: string
}

const pageInsets = {
  "--page-x": { base: "0.75rem", lg: "1.25rem", xl: "1.5rem" },
  "--page-y": { base: "0.75rem", md: "1.25rem" },
}

export function Editor(props: EditorProps) {
  const { session, notice, back, reload } = props.state
  if (!session)
    return (
      <HStack css={pageInsets} px="var(--page-x)" py="var(--page-y)">
        <Button onClick={() => back()}>
          <ArrowLeft />
          Back to apps
        </Button>
        <StateMessage flex="1" role="alert">
          {notice?.message}
        </StateMessage>
        <Button onClick={reload}>Reload</Button>
      </HStack>
    )
  return <Details {...props} session={session} />
}

function useRevealError(error: string | LibraryState["notice"]) {
  useLayoutEffect(() => {
    if (error) document.documentElement.scrollTop = 0
  }, [error])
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
    appName: state.game?.name,
    onNotify,
    loadSettings: false,
  })
  const api = connectAppLaunchOptions(service)
  const { activeTab, pendingConfirmation: prompt } = api
  const showCommand = activeTab !== "__advanced" && activeTab !== "__presets"
  const group = api.groups.find((name) => api.groupTabId(name) === activeTab)
  const [query, setQuery] = useState("")
  const clearQuery = useCallback(() => setQuery(""), [])
  const [folderError, setFolderError] = useState<string>()
  const [edit, setEdit] = useState<{ id?: string }>()
  const editOption = useCallback((id: string) => setEdit({ id }), [])
  const [rename, setRename] = useState<string>()
  const [expanded, setExpanded] = useState(commandExpanded)
  const page = useRef<HTMLDivElement>(null)
  const commandPanel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const scroller = document.documentElement
    const content = page.current
    const panel = commandPanel.current
    if (!content || !panel) return

    // Remember the user's position before a resize changes the scroll range.
    let atEnd = false
    const trackEnd = () => {
      atEnd =
        scroller.scrollTop > 0 &&
        scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 1
    }
    const measure = () => {
      content.style.setProperty(
        "--command-height",
        `${panel.getBoundingClientRect().height}px`,
      )
      if (atEnd)
        scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight
      else if (
        content.contains(document.activeElement) &&
        !document.activeElement?.closest("header")
      )
        document.activeElement?.scrollIntoView?.({ block: "nearest" })
    }
    window.addEventListener("scroll", trackEnd)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(panel, { box: "border-box" })
    return () => {
      window.removeEventListener("scroll", trackEnd)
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
  const addOption = useRef<HTMLButtonElement>(null)
  const inactiveApply = useRef<HTMLButtonElement>(null)
  const restoreApplyFocus = useRef(false)
  useLayoutEffect(() => {
    if (api.state !== "ready" || !restoreApplyFocus.current) return
    restoreApplyFocus.current = false
    // Applying disables the focused action and success removes the warning.
    // Keep an intentional focus move elsewhere intact.
    if (document.activeElement === document.body)
      (inactiveApply.current ?? addOption.current)?.focus({
        preventScroll: true,
      })
  }, [api.state])
  useEffect(clearQuery, [activeTab, clearQuery])
  const term = activeTab === "__presets" ? "" : query.trim().toLowerCase()
  const matches = (value: string) => value.toLowerCase().includes(term)
  const activeOnly = activeTab === activeViewId && !term
  const acrossGroups = activeOnly || !!term
  const includeRow = (row: Row) =>
    !term || matches(row.displayName) || matches(row.launchOption.name)
  const ungrouped = { local: api.localItems, global: api.globalItems }
  const draft = session.rejectedOriginal
  const original = draft ?? api.originalLaunchOptions
  const hiddenOnly = activeTab === hiddenViewId
  const hiddenItems =
    hiddenOnly || term ? api.hiddenItems.filter(includeRow) : []
  const sectionGroups =
    term && !hiddenOnly
      ? ["", ...api.groups]
      : activeOnly || group
        ? [group ?? ""]
        : null
  const originalField = (term
    ? matches("Original launch options")
    : activeTab === "local" ||
      (activeOnly && (draft !== undefined || !!original.trim()))) && (
    <Stack {...card} gap="1" as="label" fontSize="sm" fontWeight="semibold">
      Original launch options
      <Input
        {...field}
        aria-label="Original launch options"
        fontWeight="normal"
        fontFamily="mono"
        readOnly={disabled}
        value={original}
        onChange={(event) =>
          (session.editOriginal ?? api.setOriginalLaunchOptions)(
            event.target.value,
          )
        }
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
                hidden={settings.store.state.hiddenLaunchOptions}
                groupPosition={
                  activeTab === activeViewId
                    ? "above"
                    : term
                      ? "inline"
                      : undefined
                }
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
  const sections =
    sectionGroups &&
    api.groupSectionOrder
      .map((scope) => {
        // Each group owns its hierarchy, sort order and dropdown IDs.
        const trees = sectionGroups.flatMap((name) => {
          const items = activeOnly
            ? api.activeItems(scope)
            : (name ? api.groupedItems[name] : ungrouped)[scope]
          const nodes = optionTree(items, includeRow)
          return nodes.length ? [renderTree(nodes, name)] : []
        })
        const original = scope === "local" && originalField
        if (!trees.length && !original) return null
        return (
          <Stack as="section" gap={optionGap} key={scope}>
            <Heading {...detailsSectionTitle}>
              {scope === "local" ? "Local" : "Global"}
            </Heading>
            {original}
            {trees}
          </Stack>
        )
      })
      .filter(Boolean)
  const hiddenRows = hiddenItems.map(
    ({ launchOption: item, hasHiddenChildren }) => (
      <HStack {...card} key={item.id} wrap="wrap">
        <Box flex="1 1 9rem" minW="0" overflowWrap="anywhere">
          <OptionGroup group={item.group} />
          <Text fontWeight="semibold" fontSize="sm">
            {item.name || "Unnamed"}
          </Text>
        </Box>
        {hasHiddenChildren && (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => api.unhideOption(item, true)}
          >
            Unhide with children
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => api.unhideOption(item)}
        >
          Unhide
        </Button>
      </HStack>
    ),
  )
  const error = state.notice?.message || runError
  useLayoutEffect(() => {
    document.documentElement.scrollTop = 0
  }, [activeTab, query])
  useRevealError(state.notice)
  useRevealError(runError)
  useRevealError(folderError)
  const notices = (
    <>
      {folderError && (
        <ErrorBanner message={folderError}>
          <Button size="xs" onClick={() => setFolderError(undefined)}>
            Dismiss
          </Button>
        </ErrorBanner>
      )}
      {error && (
        <ErrorBanner
          message={
            draft === undefined
              ? error
              : error + " Reload discards the unsaved Original."
          }
        >
          {draft !== undefined && (
            <Button
              size="xs"
              disabled={disabled}
              onClick={session.retryOriginal}
            >
              Retry
            </Button>
          )}
          {state.notice && (
            <Button size="xs" onClick={state.reload}>
              Reload
            </Button>
          )}
        </ErrorBanner>
      )}
      {!state.editable && (
        <Alert.Root status="warning">
          <Alert.Description>
            {state.game?.readOnlyReason ?? state.library?.ipcStatus}
          </Alert.Description>
        </Alert.Root>
      )}
    </>
  )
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
          onRenameGroup={setRename}
          onClearSearch={clearQuery}
        />
        <Box
          key={activeTab}
          ref={page}
          data-page-content=""
          className={styles.page}
          data-command={showCommand ? "" : undefined}
          onFocus={(event) => {
            if (
              event.target.matches(":focus-visible") &&
              !event.target.closest("header")
            )
              event.target.scrollIntoView?.({ block: "nearest" })
          }}
        >
          <Stack gap="6" maxW="720px" pb="var(--focus-bottom, 0px)">
            {activeTab === "__presets" ? (
              <AppPresets
                session={session}
                disabled={disabled}
                query={query}
                setQuery={setQuery}
                notices={notices}
                openStores={() => state.select("recipeStores")}
                reset={api.resetSelection}
              />
            ) : hiddenOnly ? (
              <>
                <PageHeader>
                  <SearchField
                    shortcut
                    label="Search launch options"
                    value={query}
                    update={setQuery}
                  />
                </PageHeader>
                {notices}
                <Stack gap={optionGap}>
                  {hiddenRows.length ? (
                    hiddenRows
                  ) : (
                    <StateMessage>
                      {api.hiddenItems.length
                        ? "No matching hidden launch options."
                        : "No hidden launch options."}
                    </StateMessage>
                  )}
                </Stack>
              </>
            ) : activeTab === "__advanced" ? (
              <>
                {notices}
                <Advanced api={api} session={session} disabled={disabled} />
              </>
            ) : (
              <>
                <PageHeader gap="3">
                  <SearchField
                    shortcut
                    label="Search launch options and presets"
                    value={query}
                    update={setQuery}
                  />
                  <Button
                    ref={addOption}
                    px={{ lgDown: "0" }}
                    disabled={disabled}
                    onClick={() => setEdit({})}
                    aria-label="Add launch option"
                  >
                    <Plus />
                    <Box as="span" hideBelow="lg">
                      Add launch option
                    </Box>
                  </Button>
                </PageHeader>
                {notices}
                {api.showInactiveAutoManageWarning && (
                  <Alert.Root status="warning" flexWrap="wrap">
                    <Alert.Content
                      flex="1 1 16rem"
                      minW="0"
                      overflowWrap="anywhere"
                    >
                      <Alert.Title>Inactive</Alert.Title>
                      <Alert.Description>
                        {api.inactiveMessage}
                      </Alert.Description>
                    </Alert.Content>
                    {api.showApply && (
                      <Button
                        ref={inactiveApply}
                        size="xs"
                        ms="auto"
                        disabled={
                          disabled ||
                          !!prompt ||
                          session.sync.isAutomaticApplyPending(appId)
                        }
                        onClick={(event) => {
                          restoreApplyFocus.current =
                            document.activeElement === event.currentTarget
                          api.apply()
                        }}
                      >
                        Apply DLO command
                      </Button>
                    )}
                  </Alert.Root>
                )}
                {sections ? (
                  !!sections.length && (
                    <Stack gap="6" flexShrink="0">
                      {sections}
                    </Stack>
                  )
                ) : (
                  <Stack gap={optionGap}>
                    {originalField}
                    {renderTree(
                      optionTree(
                        activeTab === "local"
                          ? api.localItems
                          : api.globalItems,
                        includeRow,
                      ),
                    )}
                  </Stack>
                )}
                {term && (
                  <AppPresets
                    session={session}
                    disabled={disabled}
                    term={term}
                    hasOptions={!!sections?.length || !!hiddenRows.length}
                  />
                )}
                {!!hiddenRows.length && (
                  <Stack as="section" gap={optionGap}>
                    <Heading {...detailsSectionTitle}>Hidden</Heading>
                    {hiddenRows}
                  </Stack>
                )}
              </>
            )}
          </Stack>
        </Box>
        {showCommand && (
          <Box
            {...card}
            ref={commandPanel}
            className={styles.command}
            px="1"
            py="0"
            bg="bg.panel"
          >
            <Button
              variant="ghost"
              w="full"
              my="1"
              justifyContent="start"
              color="fg"
              flexShrink="0"
              _expanded={{ bg: "transparent", _hover: { bg: "bg.active" } }}
              aria-expanded={expanded}
              onClick={toggleCommand}
            >
              <Terminal color="var(--dlo-accent)" />
              Current launch command
              <Box ms="auto" color="fg.muted">
                {expanded ? <ChevronUp /> : <ChevronDown />}
              </Box>
            </Button>
            {expanded && (
              <CurrentCommandContent
                appId={appId}
                source={session.previewSource()}
                windowsCommands={session.windowsCommands}
                windowsShortcut={session.windowsShortcut}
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
        <GroupDialog
          group={rename}
          settings={settings}
          api={api}
          disabled={disabled}
          close={() => setRename(undefined)}
        />
      )}
      {prompt?.type === "resetSelection" ? (
        <Confirmation
          api={api}
          action="Reset"
          title="Reset launch options selection"
        >
          Do you want to reset the launch options selection for this app?
        </Confirmation>
      ) : (
        prompt &&
        prompt.type !== "renameGroup" && (
          <Confirmation
            api={api}
            action={prompt.type === "deleteOption" ? "Confirm" : "Delete"}
            title={
              prompt.type === "deleteOption"
                ? prompt.valueId
                  ? "Remove launch options"
                  : "Remove launch option"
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
                  ? `Do you want to remove ${prompt.ids.length} launch option${prompt.ids.length === 1 ? "" : "s"}?`
                  : `Do you want to remove the "${prompt.name || "Unnamed"}" launch option?`
                : "Delete all original launch options backups for this app?"}
          </Confirmation>
        )
      )}
    </>
  )
}

function GroupDialog({
  group,
  settings,
  api,
  disabled,
  close,
}: {
  group: string
  settings: DesktopCore["settings"]
  api: Api
  disabled: boolean
  close: () => void
}) {
  const [value, setValue] = useState(group)
  const [review, setReview] = useState<"rename" | "merge" | "ungroup">()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const [targets] = useState(() =>
    settings.store.state.launchOptions.filter(
      (option) => option.group === group,
    ),
  )
  const next = value.trim() ? value : ""

  // The old menu trigger no longer exists after moving its group.
  // Wait for the dialog focus trap to unmount before focusing the new tab.
  const renamed = useRef(false)
  useEffect(() => {
    return () => {
      if (renamed.current)
        requestAnimationFrame(() => {
          document
            .querySelector<HTMLElement>('[data-group-tab][aria-pressed="true"]')
            ?.focus()
        })
    }
  }, [])

  async function save() {
    if (saving || !review) return
    if (next === group) {
      close()
      return
    }
    setSaving(true)
    try {
      if (disabled)
        throw new Error(
          "Cannot rename the group right now. Retry or restore the original name.",
        )
      await settings.update((draft) => {
        // A queued rename must not silently become a merge.
        if (
          review === "rename" &&
          draft.launchOptions.some((item) => item.group === next)
        )
          throw new Error("The destination group now exists. Review the merge.")
        createLaunchOptionActions((recipe) =>
          recipe(draft),
        ).updateLaunchOptionsGroup(group, next, targets)
      })
      api.selectTab(next ? api.groupTabId(next) : "local")
      renamed.current = true
      close()
    } catch (reason) {
      setSaving(false)
      setReview(undefined)
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  if (review)
    return (
      <Confirmation
        api={{ confirm: save, cancel: () => !saving && setReview(undefined) }}
        title="Edit group"
        action="Save"
      >
        {next
          ? `Move all launch options from "${group}" to "${next}"?`
          : `Ungroup all launch options in "${group}"?`}
      </Confirmation>
    )
  return (
    <Modal title="Edit group" close={close}>
      <EditableChoice
        label="Group"
        description="Move all launch options in this group together. Use an existing group to merge them, or leave empty to ungroup them."
        choices={quickSelectChoices(
          settings.store.state.launchOptions,
          "group",
        )}
        disabled={disabled}
        inDialog
        value={value}
        error={error}
        onChange={(name) => {
          setError(undefined)
          setValue(name)
        }}
      />
      <Button
        disabled={disabled}
        onClick={() =>
          setReview(
            !next
              ? "ungroup"
              : settings.store.state.launchOptions.some(
                    (item) => item.group === next,
                  )
                ? "merge"
                : "rename",
          )
        }
      >
        Save
      </Button>
    </Modal>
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
  onClearSearch,
  disabled,
  api,
}: EditorProps & {
  api: Api
  disabled: boolean
  onFolderError: (message?: string) => void
  onRenameGroup: (name: string) => void
  onClearSearch: () => void
}) {
  const panelGap = "2"
  const { game, locked } = state
  const group = api.activeTab
  const advanced = group === "__advanced"
  const [groupsQuery, setGroupsQuery] = useState("")
  // Reselecting a tab doesn't change activeTab. Keep the memoized actions
  // independent of the current tab and both search values.
  function selectTab(id: string) {
    setGroupsQuery("")
    onClearSearch()
    api.selectTab(id)
  }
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
          remove: () => api.requestDeleteGroup(name),
        })),
        { name: "Hidden", id: hiddenViewId, Icon: EyeOff },
      ].map((row) => ({
        ...row,
        select: () => selectTab(row.id),
      })),
    [
      onClearSearch,
      state.session,
      state.session?.settings.store.state.launchOptions,
      state.session?.settings.store.state.hiddenLaunchOptions,
    ],
  )
  const [openingFolder, setOpeningFolder] = useState(false)
  async function openFolder() {
    if (!game || openingFolder) return
    onFolderError()
    setOpeningFolder(true)
    try {
      await openAppFolder(game, state.library!.activeUser)
    } catch (reason) {
      onFolderError(`Could not open the folder for ${game.name}. ${reason}`)
    } finally {
      setOpeningFolder(false)
    }
  }
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (document.activeElement === document.body)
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
      className={styles.panel}
      w="var(--panel-width)"
      zIndex="1"
      bg="bg.panel"
      rounded="12px"
      border="1px solid var(--dlo-border)"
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
          background={`var(--dlo-header), ${dots}, ${art} center / cover`}
        />
        <DesktopTooltip label="Back to apps">
          <IconButton
            ref={back}
            aria-label="Back to apps"
            variant="outline"
            disabled={locked}
            onClick={() => state.back()}
          >
            <ArrowLeft />
          </IconButton>
        </DesktopTooltip>
        <Box minW="0" flex="1" textShadow="0 1px 5px var(--dlo-canvas)">
          <DesktopTooltip label={game.name}>
            <Heading
              as="h1"
              truncate
              fontFamily="inherit"
              fontSize={{ base: "lg", xl: "22px" }}
              letterSpacing="-0.6px"
            >
              {game.name}
            </Heading>
          </DesktopTooltip>
          <HStack
            gap={{ base: "1", xl: "2" }}
            color="fg.muted"
            fontSize={{ base: "xs", xl: "sm" }}
            lineHeight={{ base: "16px", xl: "21px" }}
          >
            {!game.shortcutId && (
              <SiSteam size={16} aria-hidden style={{ flexShrink: 0 }} />
            )}
            <Text color="fg" fontWeight="medium">
              {appSourceLabel(game)}
            </Text>
            <span>·</span>
            <Text overflowWrap="anywhere">App ID {game.appId}</Text>
          </HStack>
        </Box>
      </HStack>
      <Stack px="3" pb="3" flex="1" minH="0" gap={panelGap} overflowY="auto">
        <DesktopTooltip label={`Run ${game.name}`}>
          <Button
            w="full"
            disabled={
              locked ||
              running ||
              api.state === "applying" ||
              !!state.libraryError
            }
            loading={running}
            onClick={onRun}
          >
            <Play fill="currentColor" strokeWidth={0} /> Run
          </Button>
        </DesktopTooltip>
        <Button
          w="full"
          variant="outline"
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
        <Stack gap={panelGap} className={styles.groups}>
          {matches.map(({ id, ...row }) => (
            <GroupRow
              key={id}
              {...row}
              count={
                id === hiddenViewId ? api.hiddenItems.length : api.tabCounts[id]
              }
              selected={group === id}
              disabled={disabled}
              onRenameGroup={onRenameGroup}
            />
          ))}
          {!matches.length && (
            <StateMessage fontSize="sm" color={muted} p="2">
              No matching groups
            </StateMessage>
          )}
        </Stack>
        <Stack
          borderTop="1px solid var(--dlo-border)"
          pt={panelGap}
          gap={panelGap}
        >
          <Button
            w="full"
            justifyContent="start"
            variant="ghost"
            color="fg"
            aria-pressed={group === "__presets"}
            _pressed={{ bg: "bg.emphasized", color: "brand.emphasis" }}
            onClick={() => selectTab("__presets")}
          >
            <ListChecks color={group === "__presets" ? undefined : muted} />{" "}
            Presets
          </Button>
          <Button
            w="full"
            justifyContent="start"
            variant="ghost"
            color="fg"
            aria-pressed={advanced}
            _pressed={{ bg: "bg.emphasized", color: "brand.emphasis" }}
            onClick={() => selectTab("__advanced")}
          >
            <SlidersHorizontal color={advanced ? undefined : muted} />
            Advanced
          </Button>
        </Stack>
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
      bg={selected ? "bg.emphasized" : undefined}
      color={selected ? "brand.emphasis" : "fg"}
      _hover={{ bg: "bg.active" }}
    >
      <DesktopTooltip label={name}>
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
          data-group-tab=""
          aria-pressed={selected}
          aria-label={
            remove && (name === "Active" || name === "Hidden")
              ? `${name} group ${count}`
              : undefined
          }
          onClick={select}
        >
          <Icon color={selected ? undefined : muted} />
          <Text as="span" truncate>
            {name}
          </Text>
          <Badge ms="auto" bg="bg.indicator" color="fg">
            {count}
          </Badge>
        </Button>
      </DesktopTooltip>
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
    'input[type="checkbox"], button[role="combobox"]',
  )
  if (!control) return
  control.focus({ preventScroll: true })
  control.click()
}

const optionControlSize = "sm"

function OptionGroup({ group }: { group?: string }) {
  return group ? (
    <Text fontSize="xs" color={muted}>
      {group}
    </Text>
  ) : null
}

// The core rebuilds row objects and actions on each snapshot. Its actions
// capture the immutable catalog, including choices outside the visible group.
// Refresh every row when that catalog changes, otherwise only affected rows.
const OptionRow = memo(
  OptionRowView,
  (a, b) =>
    a.catalog === b.catalog &&
    a.hidden === b.hidden &&
    a.api.showCommands === b.api.showCommands &&
    a.groupPosition === b.groupPosition &&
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
  groupPosition,
  showFullName,
  api,
  disabled,
  onEdit,
}: {
  row: Row
  catalog: Row["launchOption"][]
  hidden?: string[]
  groupPosition?: "above" | "inline"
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
  const active = "var(--dlo-emphasis)"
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
      _checked={{ bg: "bg.active" }}
    >
      <Box flex="1" minW="0" overflowWrap="anywhere">
        {groupPosition === "above" && <OptionGroup group={item.group} />}
        <Text fontWeight="semibold" fontSize="sm">
          {label !== displayName && (
            <Box as="span" color={muted}>
              {label.slice(0, label.lastIndexOf(displayName))}
            </Box>
          )}
          {displayName}
          {groupPosition === "inline" && item.group && (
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
                  <span
                    style={{
                      color: !isChecked && isActive ? active : undefined,
                    }}
                  >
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
        <DesktopSelect
          size={optionControlSize}
          width="min(44%,174px)"
          label={label}
          disabled={disabled}
          value={row.selectedId}
          items={row.choices.map((option) => ({
            value: option.id,
            label: option.valueName || option.on || option.name,
          }))}
          onChange={(id) => api.selectValueId(item.valueId, id)}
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
        size={optionControlSize}
        label={label + " actions"}
        disabled={disabled}
        items={{
          Edit: () => {
            if (api.canEditOption(id)) onEdit(id)
          },
          Duplicate: () => api.duplicateOption(id),
          Hide: () => api.hideOption(item),
          ...(row.hasChildren && {
            "Hide with children": () => api.hideOption(item, true),
          }),
          Remove: () => api.requestDeleteOption(id),
        }}
      />
    </HStack>
  )
}
function CommandField({
  label,
  command,
  actions,
  autoresize = false,
}: {
  label: string
  command: string
  actions?: ReactNode
  autoresize?: boolean
}) {
  const id = useId()
  return (
    <Stack gap="1">
      <chakra.label htmlFor={id} fontSize="sm">
        {label}
      </chakra.label>
      <HStack align="flex-start">
        <Textarea
          id={id}
          value={command}
          placeholder="(empty)"
          readOnly
          spellCheck={false}
          autoresize={autoresize}
          rows={autoresize ? 1 : 2}
          resize="none"
          flex="1"
          minW="0"
          minH="0"
          bg="bg.control"
          fontFamily="mono"
          fontSize="sm"
          lineHeight="24px"
          py="1"
          overflowY={autoresize ? "hidden" : "auto"}
          overflowWrap="anywhere"
          userSelect="text"
        />
        {actions}
      </HStack>
    </Stack>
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
  const applyTitle = useId()
  const manualTitle = useId()
  const overrideId = useId()
  const hintId = useId()
  const showApply = api.showApply
  const manualDisabled = disabled || !api.canManuallyChange
  return (
    <>
      <ul className={styles.tree}>
        <li>
          <Stack {...card} py="4">
            <Toggle
              label={`Disable "${autoManageLabel}" for this app`}
              checked={api.disableAutoManage}
              disabled={disabled}
              change={api.setDisableAutoManage}
            />
          </Stack>
          {(showApply || api.showRevert || api.showReset) && (
            <ul className={styles.tree}>
              {showApply && (
                <li>
                  <div className={styles.content}>
                    <Stack
                      {...card}
                      role="group"
                      aria-labelledby={applyTitle}
                      py="4"
                      fontSize="sm"
                    >
                      <Text id={applyTitle} fontWeight="semibold">
                        Apply DLO command for this app
                      </Text>
                      <CommandField
                        label="Current"
                        command={api.currentCommand}
                      />
                      <Button
                        alignSelf="end"
                        disabled={
                          disabled ||
                          session.sync.isAutomaticApplyPending(session.appId)
                        }
                        onClick={api.apply}
                      >
                        Apply
                      </Button>
                    </Stack>
                  </div>
                </li>
              )}
              {(api.showRevert || api.showReset) && (
                <li>
                  <div className={styles.content}>
                    <Stack
                      {...card}
                      role="group"
                      aria-labelledby={manualTitle}
                      aria-disabled={manualDisabled}
                      py="4"
                      fontSize="sm"
                      overflowWrap="anywhere"
                      _disabled={{
                        opacity: 0.5,
                        "& textarea::placeholder": { color: "inherit" },
                      }}
                    >
                      <Text id={manualTitle} fontWeight="semibold">
                        {api.showRevert
                          ? "Revert app launch options to original value"
                          : "Reset app launch options to empty value"}
                      </Text>
                      <CommandField
                        label="Current"
                        command={api.currentCommand}
                      />
                      <CommandField
                        label="Original"
                        command={api.originalLaunchOptions}
                      />
                      <Button
                        alignSelf="end"
                        disabled={manualDisabled}
                        // The group already applies the disabled opacity.
                        _disabled={{ opacity: 1 }}
                        onClick={api.showRevert ? api.revert : api.reset}
                      >
                        {api.showRevert ? "Revert" : "Reset"}
                      </Button>
                    </Stack>
                  </div>
                </li>
              )}
            </ul>
          )}
        </li>
        {api.capabilities.overrideCommand && (
          <li>
            <Stack {...card} py="4" gap="1">
              <Toggle
                label="Enable %command% override"
                checked={api.overrideCommandEnabled}
                disabled={disabled}
                change={api.setOverrideCommandEnabled}
              />
              <Text fontSize="sm" color="fg.muted">
                Replace the default command for this app
              </Text>
            </Stack>
            {api.overrideCommandEnabled && (
              <ul className={styles.tree}>
                <li>
                  <div className={styles.content}>
                    <Stack {...card} py="4" gap="1" fontSize="sm">
                      <chakra.label htmlFor={overrideId} fontWeight="semibold">
                        Override command
                      </chakra.label>
                      <HStack>
                        <Input
                          {...field}
                          id={overrideId}
                          aria-describedby={hintId}
                          spellCheck={false}
                          minW="0"
                          flex="1"
                          fontFamily="mono"
                          disabled={disabled}
                          value={api.overrideCommand}
                          placeholder="/path/to/another/app.extension"
                          onChange={(event) =>
                            api.setOverrideCommand(event.target.value)
                          }
                        />
                        <Button
                          variant="outline"
                          disabled={disabled || !api.canBrowseOverride}
                          onClick={api.browseOverride}
                        >
                          Browse
                        </Button>
                      </HStack>
                      <Text id={hintId} color="fg.muted">
                        A value is required to enable override
                      </Text>
                    </Stack>
                  </div>
                </li>
              </ul>
            )}
          </li>
        )}
        <li>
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
        </li>
        <li>
          <HStack {...card} justify="space-between">
            <Text fontSize="sm" fontWeight="semibold">
              Reset launch options selection
            </Text>
            <Button
              aria-label="Reset launch options selection"
              variant="outline"
              disabled={disabled}
              onClick={api.resetSelection}
            >
              Reset
            </Button>
          </HStack>
        </li>
      </ul>
      {backups && <Backups session={session} close={() => setBackups(false)} />}
    </>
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
    inlineLoadError: true,
  })
  const api = connectBackups(service)
  const prompt = api.pendingConfirmation
  return (
    <Modal title="Original launch options backups" close={close}>
      {api.state === "loading" || api.state === "restoring" ? (
        <StateMessage role="status">
          {api.state === "loading"
            ? "Loading backups..."
            : "Restoring backup..."}
        </StateMessage>
      ) : api.loadError ? (
        <ErrorBanner message={api.loadError}>
          <Button size="xs" onClick={api.reload}>
            Reload
          </Button>
        </ErrorBanner>
      ) : !api.backups.length ? (
        <StateMessage>
          No original launch options backups found for this app.
        </StateMessage>
      ) : (
        api.backups.map((row) => {
          const timestamp = new Date(row.date).toLocaleString()
          return (
            <CommandField
              key={row.id}
              autoresize
              label={timestamp}
              command={row.command}
              actions={
                <Actions
                  inDialog
                  size="sm"
                  label={`Backup actions for ${timestamp}`}
                  items={{
                    Restore: () => api.restore(row.id),
                    "Copy to clipboard": () => api.copy(row.id),
                    Delete: () => api.requestDelete(row.id),
                  }}
                />
              }
            />
          )
        })
      )}
      {prompt && (
        <Confirmation title={prompt.title} api={api}>
          {prompt.description}
        </Confirmation>
      )}
    </Modal>
  )
}
