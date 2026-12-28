import {
  Alert,
  Box,
  Button,
  Flex,
  Heading,
  Input,
  Stack,
  Text,
  chakra,
} from "@chakra-ui/react"
import { useStore } from "@tanstack/react-store"
import { useMachine } from "@zag-js/react"
import {
  connectEnvVarMergeEditor,
  connectMasterDetail,
  envVarMergeEditorMachine,
  masterDetailMachine,
} from "launch-options-core/machines"
import { managerItemKey } from "launch-options-core/shared"
import { GitBranch, Plus, Terminal } from "lucide-react"
import { useLayoutEffect, useRef } from "react"
import type { Catalog } from "./desktop-core"
import { StateMessage } from "./state-message"
import { Confirmation, InlineOptionForm } from "./option-dialog"
import type { LibraryState, Manager } from "./use-library"

function MergeForm({
  session,
  id,
  visible = true,
}: {
  session: Catalog
  id?: string
  visible?: boolean
}) {
  const api = connectEnvVarMergeEditor(
    useMachine(envVarMergeEditorMachine, {
      settings: session.settings,
      onNotify: session.onNotify,
      mode: id ? "edit" : "create",
      id,
    }),
  )
  if (!visible || !api.data) return null
  return (
    <Stack gap="4">
      <Box as="label" fontSize="sm">
        Environment variable name
        <Input
          mt="1"
          bg="bg.control"
          placeholder="E.g.: WINEDLLOVERRIDES"
          value={api.data.name}
          disabled={api.submitting}
          onChange={(e) => api.setField("name", e.target.value)}
        />
      </Box>
      <Stack gap="1" fontSize="sm">
        <Box as="label">
          Delimiter
          <Input
            mt="1"
            bg="bg.control"
            placeholder="E.g.: ; or ,"
            value={api.data.delimiter}
            disabled={api.submitting}
            onChange={(e) => api.setField("delimiter", e.target.value)}
          />
        </Box>
        <Text color="fg.muted">
          Used to join values when this variable appears in multiple active
          launch options
        </Text>
      </Stack>
      {id ? (
        <Button
          colorPalette="red"
          variant="plain"
          disabled={!api.canDelete}
          onClick={api.requestDelete}
        >
          Remove environment variable merge
        </Button>
      ) : (
        <Button disabled={!api.canSubmit} onClick={api.submit}>
          Add environment variable merge
        </Button>
      )}
      {api.pendingConfirmation && (
        <Confirmation
          api={api}
          title="Remove environment variable merge"
          action="Confirm"
        >{`Do you want to remove the "${api.pendingConfirmation.name}" environment variable merge?`}</Confirmation>
      )}
    </Stack>
  )
}

function Definitions({
  session,
  collection,
  editable,
}: {
  session: Catalog
  collection: Manager
  editable: boolean
}) {
  const api = connectMasterDetail(
    useMachine(masterDetailMachine, { settings: session.settings, collection }),
  )
  const readOnly = useStore(session.settings.readOnly)
  const isLaunch = collection === "launchOptions"
  const Icon = isLaunch ? Terminal : GitBranch
  const Form = isLaunch ? InlineOptionForm : MergeForm
  const panel = useRef<HTMLFieldSetElement>(null)
  const create = useRef<HTMLButtonElement>(null)
  const previous = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (panel.current) panel.current.scrollTop = 0
    if (
      api.isNew &&
      previous.current !== null &&
      !api.items.some((item) => item.id === previous.current)
    )
      create.current?.focus()
    previous.current = api.isNew ? null : api.selectedId
  }, [api.selectedId, api.isNew, api.navKey])
  function entry(id: string | null, label: string) {
    const active = api.isNew ? id === null : api.selectedId === id
    return (
      <Button
        ref={id === null ? create : undefined}
        key={id === null ? "new" : managerItemKey(id)}
        variant="ghost"
        aria-pressed={active}
        onClick={() => api.select(id)}
        color={active ? "brand.emphasis" : "fg"}
        bg={active ? "bg.emphasized" : undefined}
        _hover={{ bg: active ? "bg.emphasized" : "bg.active" }}
        flexShrink="0"
        justifyContent="start"
        px="3"
        gap="3"
      >
        {id === null ? <Plus /> : <Icon />}
        <Text as="span" truncate>
          {label}
        </Text>
      </Button>
    )
  }
  return (
    <Flex align="start" flex="1" minH="0" gap="4">
      <Stack
        as="nav"
        aria-label={
          isLaunch ? "Launch options list" : "Environment variable merges list"
        }
        w="30%"
        maxW="360px"
        maxH="full"
        overflowY="auto"
        p="2"
        gap="1"
        bg="bg.panel"
        borderWidth="1px"
        rounded="12px"
      >
        {entry(null, isLaunch ? "New launch option" : "New merge")}
        {api.items.map(({ id, title }) => entry(id, title))}
      </Stack>
      <chakra.fieldset
        ref={panel}
        disabled={!editable || readOnly}
        minW="0"
        flex="1"
        maxH="full"
        overflowY="auto"
        p="5"
        bg="bg.panel"
        borderWidth="1px"
        rounded="12px"
      >
        {/* Keep the New draft mounted across selection and optimistic rollbacks. */}
        <Form session={session} visible={api.isNew} />
        {!api.isNew && (
          <Form session={session} key={api.selectedId} id={api.selectedId} />
        )}
      </chakra.fieldset>
    </Flex>
  )
}

export function Management({
  state,
  collection,
}: {
  state: LibraryState
  collection: Manager
}) {
  return (
    <>
      <Heading
        as="h1"
        fontFamily="inherit"
        fontSize="30px"
        lineHeight="36px"
        fontWeight="semibold"
      >
        {collection === "launchOptions"
          ? "Launch options"
          : "Environment variable merges"}
      </Heading>
      {state.notice && (
        <Alert.Root status="error" role="alert">
          <Alert.Description flex="1" overflowWrap="anywhere">
            {state.notice}
          </Alert.Description>
          <Button variant="outline" onClick={state.reload}>
            Reload
          </Button>
        </Alert.Root>
      )}
      {state.catalog && (
        <>
          {!state.editable && (
            <StateMessage color="fg.muted">
              {state.library?.ipcStatus}
            </StateMessage>
          )}
          <Definitions
            session={state.catalog}
            collection={collection}
            editable={state.editable}
          />
        </>
      )}
    </>
  )
}
