import {
  Alert,
  Badge,
  Box,
  Button,
  Flex,
  Heading,
  HStack,
  IconButton,
  Input,
  InputGroup,
  Menu,
  NativeSelect,
  Portal,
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
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  EllipsisVertical,
  Globe,
  Layers,
  Monitor,
  Play,
  Plus,
  Search,
  SlidersHorizontal,
  Terminal,
} from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { SiSteam } from "react-icons/si"
import { OptionDialog, Modal, Confirmation, Toggle } from "./option-dialog"
import type { DesktopCore } from "./desktop-core"
import type { LibraryState } from "./use-library"
import styles from "./editor.module.css"

type Api = ReturnType<typeof connectAppLaunchOptions>
type Row = Api["localItems"][number]
type OptionNode = { row: Row; children: OptionNode[] }

// Use the core's sorted depths. When a parent is filtered out, promote its
// matching descendants instead of attaching them to an unrelated sibling.
function optionTree(items: Row[], matches: (text: string) => boolean) {
  const roots: OptionNode[] = []
  const parents: OptionNode[] = []
  for (const row of items) {
    while (
      parents.length &&
      parents[parents.length - 1].row.indentLevel >= row.indentLevel
    )
      parents.pop()
    if (!matches(row.displayName) && !matches(row.launchOption.name)) continue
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

export function Editor(props: EditorProps) {
  const { session, notice, operation, back, reload } = props.state
  if (!session)
    return (
      <HStack>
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
  const api = connectAppLaunchOptions(service)
  const { activeTab, pendingConfirmation: prompt } = api
  const group = api.groups.find((name) => api.groupTabId(name) === activeTab)
  const [query, setQuery] = useState("")
  const [edit, setEdit] = useState<{ id?: string }>()
  const [rename, setRename] = useState<string>()
  const [expanded, setExpanded] = useState(commandExpanded)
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
  const ungrouped = { local: api.localItems, global: api.globalItems }
  const sectionGroups = term ? ["", ...api.groups] : group ? [group] : null
  const originalField = (term
    ? matches("Original launch options")
    : activeTab === "local") && (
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
                showGroup={!!term}
                showFullName={!!term && groupName !== undefined}
                api={api}
                disabled={disabled}
                onEdit={(id) => setEdit({ id })}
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
    <Flex
      flex="1"
      w="full"
      maxW="1044px"
      alignSelf="flex-start"
      minH="0"
      gap={{ base: "3", lg: "5" }}
    >
      <AppPanel {...props} api={api} />
      <Stack flex="1" minW="0" gap="6">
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
            <Alert.Description>{state.library?.ipcStatus}</Alert.Description>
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
              {group && (
                <Actions
                  label="Group actions"
                  disabled={disabled}
                  items={{
                    Edit: () => setRename(group),
                    Delete: () => api.requestDeleteGroup(group),
                  }}
                />
              )}
            </HStack>
            <Stack key={activeTab} gap="2" flex="1" overflowY="auto" minH="0">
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
                      const items = name ? api.groupedItems[name] : ungrouped
                      const nodes = optionTree(items[scope], matches)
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
                      activeTab === "local" ? api.localItems : api.globalItems,
                      matches,
                    ),
                  )}
                </>
              )}
            </Stack>
            <Box {...card} px="1" py="0" bg="#122335">
              <Button
                variant="ghost"
                w="full"
                justifyContent="start"
                color="#cbddeb"
                aria-expanded={expanded}
                onClick={toggleCommand}
              >
                <Terminal color="#77caff" />
                Current launch command
                <Box ms="auto">
                  {expanded ? <ChevronUp /> : <ChevronDown />}
                </Box>
              </Button>
              {expanded && (
                <Text
                  fontFamily="mono"
                  fontSize="sm"
                  maxH="24"
                  overflowY="auto"
                  overflowWrap="anywhere"
                  p="3"
                >
                  {api.currentCommand || "(empty)"}
                </Text>
              )}
            </Box>
          </>
        )}
      </Stack>
      {edit && (
        <OptionDialog
          session={session}
          id={edit.id}
          global={activeTab === "global"}
          group={group}
          close={() => setEdit(undefined)}
        />
      )}
      {rename !== undefined && group && (
        <Modal
          title="Edit group"
          close={() => setRename(undefined)}
          actions={
            <Button
              onClick={() => {
                api.renameGroup(group, rename)
                setRename(undefined)
              }}
            >
              Save
            </Button>
          }
        >
          <Input
            aria-label="Group"
            value={rename}
            onChange={(event) => setRename(event.target.value)}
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
    </Flex>
  )
}
function AppPanel({
  state,
  art,
  dots,
  running,
  onRun,
  api,
}: EditorProps & { api: Api }) {
  const { game, locked } = state
  const group = api.activeTab
  const advanced = group === "__advanced"
  const groups = [
    { name: "Local", id: "local", Icon: Monitor },
    { name: "Global", id: "global", Icon: Globe },
    ...api.groups.map((name) => ({
      name,
      id: api.groupTabId(name),
      Icon: Layers,
    })),
  ]
  const [groupsQuery, setGroupsQuery] = useState("")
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
      w={{ base: "218px", md: "255px", xl: "304px" }}
      flexShrink="0"
      bg="#121f2f"
      rounded="12px"
      border="1px solid #ffffff17"
      overflow="hidden"
      gap="0"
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
            <SiSteam /> Steam ·{" "}
            <Box as="span" hideBelow="md">
              App ID
            </Box>{" "}
            {game.appId}
          </HStack>
        </Box>
      </HStack>
      <HStack px="3" gap="2" mb="3">
        <Button
          flex="1"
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
      </HStack>
      <Stack px="3" pb="3" flex="1" minH="0" gap="3">
        <HStack>
          <SearchField
            label="Search groups"
            value={groupsQuery}
            update={setGroupsQuery}
          />
        </HStack>
        <Stack gap="1" overflowY="auto" flex="1" minH="0">
          {matches.map(({ id, name, Icon }) => {
            const count = api.tabCounts[id]
            return (
              <Button
                key={id}
                flexShrink="0"
                justifyContent="start"
                px="3"
                gap="3"
                h="44px"
                color="#d1deeb"
                variant="ghost"
                aria-pressed={!advanced && group === id}
                _pressed={{ bg: "#1c4262", color: "#c8edff" }}
                _hover={{ bg: "#243d54" }}
                onClick={() => api.selectTab(id)}
              >
                <Icon />
                <Text as="span" truncate>
                  {name}
                </Text>
                <Badge ms="auto" bg="#ffffff13" color="inherit">
                  {count}
                </Badge>
              </Button>
            )
          })}
          {!matches.length && (
            <Text fontSize="sm" color={muted} p="2">
              No matching groups
            </Text>
          )}
        </Stack>
        <Box borderTop="1px solid #2a4057" pt="2">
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
function OptionRow({
  row,
  showGroup,
  showFullName,
  api,
  disabled,
  onEdit,
}: {
  row: Row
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
  const active = "#87caff"
  return (
    <HStack {...card} minH="44px" gap="1" pe="1.5">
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
              selectedOption?.on ? (
                <span style={{ color: active }}>ON: {selectedOption.on}</span>
              ) : (
                selectedOption?.valueName || selectedOption?.name || "None"
              )
            ) : (
              <>
                {item.on && (
                  <span style={{ color: isChecked ? active : undefined }}>
                    ON: {item.on}
                  </span>
                )}
                {item.on && item.off && " | "}
                {item.off && (
                  <span style={{ color: !isChecked ? active : undefined }}>
                    OFF: {item.off}
                  </span>
                )}
                {!item.off && !item.on && "None"}
              </>
            )}
          </Text>
        )}
      </Box>
      {item.valueId ? (
        <NativeSelect.Root w="min(44%,174px)" size="sm" disabled={disabled}>
          <NativeSelect.Field
            aria-label={label}
            rounded="md"
            borderColor="#53697f"
            value={row.selectedId ?? ""}
            onChange={(event) =>
              api.selectValueId(item.valueId, event.target.value)
            }
          >
            {!row.selectedId && (
              <option value="" disabled>
                None
              </option>
            )}
            {row.choices.map((option) => (
              <option key={option.id} value={option.id}>
                {option.valueName || option.on || option.name}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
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
    <Stack overflowY="auto" gap="3">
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
