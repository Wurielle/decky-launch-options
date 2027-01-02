import {
  Box,
  Button,
  Flex,
  Grid,
  Heading,
  HStack,
  IconButton,
  Input,
  Spinner,
  Stack,
  Text,
} from "@chakra-ui/react"
import { useQuery } from "@tanstack/react-query"
import { useStore } from "@tanstack/react-store"
import type { Notification } from "launch-options-core/adapters"
import type { Recipe } from "launch-options-core/shared"
import {
  defaultRecipeStore,
  type SavedStore,
} from "launch-options-core/recipe-store/store"
import { ArrowUp, ArrowDown, Plus, RefreshCw, Store } from "lucide-react"
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { Actions } from "../actions"
import { ErrorBanner, StateMessage } from "../state-message"
import type { Catalog } from "../desktop-core"
import { Modal } from "../option-dialog"
import { fetchNoCors, readClipboardText } from "../store-platform"
import type { LibraryState } from "../use-library"
import {
  browseRecipes,
  createStoreForm,
  hasDefaultStore,
  recipeForReview,
  storeTab,
  type StoreFormError,
  type StoreFormOperation,
} from "./catalog"
import { recipeStores } from "./provider"
import { Feedback, useReview, useStoreFeedback } from "./review"

type Notify = (message: Notification) => void

function AddStore({
  onAdded,
  notify,
  close,
  hasDefault,
}: {
  onAdded: () => void
  notify: Notify
  close: () => void
  hasDefault: boolean
}) {
  const [url, setUrl] = useState("")
  const [error, setError] = useState<StoreFormError>()
  const urlId = useId()
  const errorId = useId()
  const [operation, setOperation] = useState<StoreFormOperation | null>(null)
  const [form] = useState(() =>
    createStoreForm({
      add: (url, signal) => recipeStores.add(url, signal, notify),
      onAdded,
      onUrl: setUrl,
      onError: setError,
      onBusy: setOperation,
    }),
  )
  useLayoutEffect(form.attach, [form])
  return (
    <Modal title="Add recipe store" close={close}>
      <Stack fontSize="sm" gap="1">
        <label htmlFor={urlId}>Store URL</label>
        <Input
          id={urlId}
          aria-invalid={error?.invalidUrl || undefined}
          aria-describedby={error?.invalidUrl ? errorId : undefined}
          bg="bg.control"
          value={url}
          disabled={!!operation}
          onChange={(event) => {
            if (error?.invalidUrl) setError(undefined)
            setUrl(event.target.value)
          }}
        />
        {error?.invalidUrl && (
          <Text
            id={errorId}
            role="alert"
            color="fg.error"
            overflowWrap="anywhere"
          >
            {error.message}
          </Text>
        )}
      </Stack>
      <Button
        variant="outline"
        disabled={!!operation}
        onClick={({ currentTarget }) =>
          void form.paste((signal) => readClipboardText(currentTarget, signal))
        }
      >
        {operation === "paste" ? "Reading clipboard…" : "Paste from clipboard"}
      </Button>
      {!hasDefault && (
        <Button
          variant="outline"
          disabled={!!operation}
          onClick={() => void form.add(defaultRecipeStore.url)}
        >
          Add default store
        </Button>
      )}
      {error && !error.invalidUrl && (
        <StateMessage role="alert" color="fg.error">
          {error.message}
        </StateMessage>
      )}
      <Button
        disabled={!!operation || !url.trim()}
        onClick={() => void form.add(url)}
      >
        {operation === "add" ? "Adding store…" : "Add store"}
      </Button>
    </Modal>
  )
}

function StoreRow({
  source: { store, url },
  index,
  count,
  manager,
}: {
  source: SavedStore
  index: number
  count: number
  manager: ReturnType<typeof recipeStores.manage>
}) {
  const row = useRef<HTMLDivElement>(null)
  const direction = useRef<number>()
  useLayoutEffect(() => {
    if (!direction.current) return
    const target =
      (direction.current === -1 && index > 0) || index === count - 1
        ? "up"
        : "down"
    row.current
      ?.querySelector<HTMLButtonElement>('[data-move="' + target + '"]')
      ?.focus()
    direction.current = undefined
  }, [index, count])
  return (
    <HStack
      ref={row}
      gap="2"
      rounded="8px"
      borderWidth="1px"
      bg="bg.muted"
      px="4"
      py="2"
    >
      <Box flex="1" minW="0" overflowWrap="anywhere">
        <Text fontWeight="semibold">
          {store.name}{" "}
          <Text as="span" color="brand.emphasis">
            {store.github.branch}
          </Text>
        </Text>
        <Text fontSize="sm" color="fg.muted">
          {store.description}
        </Text>
      </Box>
      {([-1, 1] as const).map((step) => {
        const up = step === -1
        const action = up ? "up" : "down"
        return (
          <IconButton
            key={step}
            data-move={action}
            aria-label={"Move " + store.name + " " + action}
            variant="outline"
            disabled={up ? index === 0 : index === count - 1}
            onClick={() => {
              direction.current = step
              manager.move(url, step)
            }}
          >
            {up ? <ArrowUp /> : <ArrowDown />}
          </IconButton>
        )
      })}
      <Actions
        size="md"
        label={"Actions for " + store.name}
        items={{
          "Update store metadata": () => void manager.update(url),
          Delete: () => manager.remove(url),
        }}
      />
    </HStack>
  )
}

function ImportableRecipes({
  source,
  session,
  notify,
}: {
  source: SavedStore
  session: Catalog
  notify: Notify
}) {
  const readOnly = useStore(session.settings.readOnly)
  const review = useReview(session.settings, notify)
  return (
    <>
      <Recipes source={source} onReview={readOnly ? undefined : review.open} />
      {review.dialog}
    </>
  )
}

function Recipes({
  source: { url, store },
  onReview,
}: {
  source: SavedStore
  onReview?: (recipe: Recipe) => void
}) {
  const [search, setSearch] = useState("")
  const recipes = useQuery(browseRecipes(store, fetchNoCors, search))
  return (
    <>
      <HStack>
        <Input
          bg="bg.control"
          aria-label="Search recipes"
          placeholder="Search recipes…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <IconButton
          variant="outline"
          aria-label="Refetch recipes"
          disabled={recipes.isFetching}
          onClick={() => void recipes.refetch()}
        >
          <RefreshCw />
        </IconButton>
      </HStack>
      {recipes.isPending || recipes.isFetching ? (
        <Spinner
          alignSelf="center"
          role="status"
          aria-label="Loading recipes"
        />
      ) : recipes.error ? (
        <StateMessage role="alert" color="fg.error">
          {recipes.error.message}
        </StateMessage>
      ) : !recipes.data.length ? (
        <StateMessage color="fg.muted">
          {search.trim() ? "No matching recipes." : "No recipes found."}
        </StateMessage>
      ) : (
        <Grid templateColumns="repeat(3,minmax(0,1fr))" gap="2">
          {recipes.data.map((recipe, index) => (
            <Button
              variant="outline"
              disabled={!onReview}
              whiteSpace="normal"
              overflowWrap="anywhere"
              h="auto"
              minH="10"
              py="2"
              key={index}
              onClick={() => onReview?.(recipeForReview(recipe, store, url))}
            >
              {recipe.name}
            </Button>
          ))}
        </Grid>
      )}
    </>
  )
}

export function RecipeStore({ state }: { state: LibraryState }) {
  const [stores, setStores] = useState<SavedStore[]>([])
  const [error, setError] = useState("")
  const { notice, setNotice, notify } = useStoreFeedback(state.notify)
  const [tab, setTab] = useState<string | undefined>(
    state.manager === "recipeStores" ? "stores" : undefined,
  )
  const [adding, setAdding] = useState(false)
  const [manager] = useState(() =>
    recipeStores.manage(setStores, setError, setNotice),
  )
  useEffect(() => {
    manager.refresh()
    return manager.dispose
  }, [manager])
  const active = storeTab(stores, tab)
  const current = stores.find((item) => "store:" + item.url === active)
  const entry = (id: string, label: string) => (
    <Button
      key={id}
      variant="ghost"
      justifyContent="start"
      textAlign="start"
      flexShrink="0"
      whiteSpace="normal"
      overflowWrap="anywhere"
      h="auto"
      minH="10"
      py="2"
      aria-pressed={active === id}
      _pressed={{ bg: "bg.emphasized", color: "brand.emphasis" }}
      onClick={() => {
        setTab(id)
        setNotice(undefined)
      }}
    >
      <Store />
      {label}
    </Button>
  )
  return (
    <>
      <Heading
        as="h1"
        fontFamily="inherit"
        fontSize="30px"
        lineHeight="36px"
        fontWeight="semibold"
      >
        Recipe store
      </Heading>
      {state.notice && (
        <ErrorBanner message={state.notice.message}>
          <Button variant="outline" onClick={state.reload}>
            Reload
          </Button>
        </ErrorBanner>
      )}
      {!state.editable &&
        !state.notice &&
        !state.libraryError &&
        state.library?.ipcStatus && (
          <StateMessage color="fg.muted">
            {state.library?.ipcStatus}
          </StateMessage>
        )}
      <Feedback notice={notice} />
      <Flex align="start" flex="1" minH="0" gap="4">
        <Stack
          as="nav"
          aria-label="Recipe store"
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
          {entry("stores", "Stores")}
          {stores.map(({ url, store }) =>
            entry(
              "store:" + url,
              stores.some(
                (other) => other.url !== url && other.store.name === store.name,
              )
                ? store.name + " (" + store.github.branch + ")"
                : store.name,
            ),
          )}
        </Stack>
        <Stack
          key={active}
          flex="1"
          minW="0"
          maxH="full"
          overflowY="auto"
          gap="2"
          p="4"
          bg="bg.panel"
          borderWidth="1px"
          rounded="12px"
        >
          {current ? (
            state.catalog && state.editable ? (
              <ImportableRecipes
                source={current}
                session={state.catalog}
                notify={notify}
              />
            ) : (
              <Recipes source={current} />
            )
          ) : (
            <>
              <Button flexShrink="0" onClick={() => setAdding(true)}>
                <Plus />
                Add recipe store
              </Button>
              {error && (
                <StateMessage role="alert" color="fg.error">
                  {error}
                </StateMessage>
              )}
              {stores.map((source, index) => (
                <StoreRow
                  key={source.url}
                  source={source}
                  index={index}
                  count={stores.length}
                  manager={manager}
                />
              ))}
              {adding && (
                <AddStore
                  hasDefault={hasDefaultStore(stores)}
                  close={() => setAdding(false)}
                  notify={setNotice}
                  onAdded={() => {
                    manager.refresh()
                    setAdding(false)
                  }}
                />
              )}
            </>
          )}
        </Stack>
      </Flex>
    </>
  )
}
