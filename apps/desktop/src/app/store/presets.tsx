import { Box, Button, HStack, Spinner, Stack, Text } from "@chakra-ui/react"
import { useQueries, useQuery } from "@tanstack/react-query"
import { useStore } from "@tanstack/react-store"
import { createPresetActions } from "launch-options-core/app-presets/actions"
import type { AppPreset } from "launch-options-core/app-presets/model"
import type { Notification } from "launch-options-core/adapters"
import { CircleCheck, RefreshCw } from "lucide-react"
import {
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from "react"
import { PageHeader } from "../page-header"
import { Actions } from "../actions"
import { SearchField, searchResultTitle } from "../search-field"
import { StateMessage } from "../state-message"
import type { DesktopCore } from "../desktop-core"
import { Modal } from "../option-dialog"
import { fetchNoCors } from "../store-platform"
import { presetRestorationKey } from "./persistence"
import { recipeStores, Persistence } from "./provider"
import { Feedback, useReview, useStoreFeedback } from "./review"
import {
  createPresetController,
  presetCatalogQuery,
  presetList,
  presetQueries,
  presetRestorationQuery,
} from "./workflow"

function Author({ author }: { author: string }) {
  return (
    <HStack
      as="span"
      display="inline-flex"
      maxW="full"
      gap="1"
      color="fg.muted"
      fontWeight="normal"
      fontSize="sm"
      lineHeight="moderate"
    >
      {author.toLowerCase() === "wurielle" && (
        <CircleCheck
          size={16}
          style={{ flexShrink: 0 }}
          role="img"
          aria-label="Verified author"
        />
      )}
      {author}
    </HStack>
  )
}

type Inputs = { session: DesktopCore; disabled: boolean }
function PresetDialog({
  session,
  disabled,
  preset,
  notify,
  close,
}: Inputs & {
  preset: AppPreset
  notify: (notice: Notification) => void
  close: () => void
}) {
  const settings = useStore(session.settings.store)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [controller] = useState(() => createPresetController(setBusy, setError))
  useEffect(() => controller.attach(new AbortController().signal), [controller])
  const catalog = useQuery(presetCatalogQuery(preset, settings, fetchNoCors))
  const review = useReview(session.settings, notify)
  const api = controller.connect(
    preset,
    {
      settings,
      loading: disabled,
      onNotify: notify,
      ...createPresetActions(session.settings.update, session.store),
    },
    catalog.data ?? [],
    review.open,
    close,
  )
  return (
    <Modal
      title={
        <Stack as="span" gap="0" align="start" overflowWrap="anywhere">
          <span>{preset.name} Preset</span>
          <Author author={preset.author} />
        </Stack>
      }
      close={api.close}
      cancelLabel="Close"
      actions={
        <Button
          disabled={busy || api.disabled}
          onClick={() => void api.apply()}
        >
          {api.hasMissing ? "Apply preset anyway" : "Apply preset"}
        </Button>
      }
    >
      <Stack gap="2" overflowWrap="anywhere">
        {preset.description && <Text>{preset.description}</Text>}
        {!!preset.notes.length && (
          <>
            Notes:
            <Box as="ul" aria-label="Preset notes" ps="5" listStyleType="disc">
              {preset.notes.map((note, index) => (
                <li key={index} style={{ whiteSpace: "pre-line" }}>
                  {note}
                </li>
              ))}
            </Box>
          </>
        )}
        {!!api.items.length && (
          <>
            Launch options:
            <Box
              as="ul"
              aria-label="Preset launch options"
              ps="5"
              listStyleType="disc"
            >
              {api.items.map(({ reference, option, missing, skipped }) => (
                <li key={JSON.stringify(reference)}>
                  {option?.name || reference.launchOptionId}
                  {option?.valueName ? " (" + option.valueName + ")" : ""}
                  {missing && " — Not imported"}
                  {skipped && " — Skipped"}
                </li>
              ))}
            </Box>
          </>
        )}
        {api.validationError && (
          <StateMessage role="alert" color="fg.error">
            {api.validationError} Resolve this before adding recipes or applying
            the preset.
          </StateMessage>
        )}
        {api.hasMissing && !api.validationError && (
          <>
            <Text>
              Some launch options have not been imported yet. Add their
              corresponding recipes to import them.
            </Text>
            {catalog.isFetching ? (
              <Spinner role="status" aria-label="Loading referenced recipes" />
            ) : (
              !!api.unavailableRecipeIds.length && (
                <>
                  Recipes unavailable:
                  <Box
                    as="ul"
                    ps="5"
                    aria-label="Unavailable recipes"
                    listStyleType="disc"
                  >
                    {api.unavailableRecipeIds.map((id) => (
                      <li key={id}>{id}</li>
                    ))}
                  </Box>
                </>
              )
            )}
          </>
        )}
        {api.hasMissing && catalog.error && (
          <StateMessage role="alert" color="fg.error">
            {catalog.error.message}
          </StateMessage>
        )}
        {error && (
          <StateMessage role="alert" color="fg.error">
            {error}
          </StateMessage>
        )}
        {api.missingRecipes.map((recipe) => (
          <Button
            variant="outline"
            key={recipe.id}
            disabled={busy || api.disabled}
            onClick={() => void api.review(recipe)}
          >
            Add {recipe.name} recipe
          </Button>
        ))}
      </Stack>
      {review.dialog}
    </Modal>
  )
}

type PresetView =
  | { openStores: () => void; reset: () => void; notices: ReactNode }
  | { term: string; hasOptions: boolean }

export function AppPresets(props: Inputs & PresetView) {
  const { session, disabled } = props
  const [query, setQuery] = useState("")
  const combined = "term" in props
  useLayoutEffect(() => {
    if (!combined) document.documentElement.scrollTop = 0
  }, [combined, query])
  const term = combined ? props.term : query.trim().toLowerCase()
  const settings = useStore(session.settings.store)
  const cache = useContext(Persistence)!
  const restoring = useQuery(
    presetRestorationQuery(presetRestorationKey, cache),
  ).isPending
  const [configuration, setConfiguration] = useState(recipeStores.read)
  const [preset, setPreset] = useState<AppPreset>()
  const { notice, notify } = useStoreFeedback(session.onNotify)
  const queries = useQueries({
    queries: presetQueries(
      configuration.stores,
      session.appId,
      fetchNoCors,
      restoring,
    ),
  })
  const { stores, pending, fetching, hasMatches, hasPresets } = presetList(
    configuration.stores,
    session.appId,
    queries,
    restoring,
    settings,
    session.store.toProfileKey(session.appId),
    term,
  )
  return (
    <>
      {!combined && (
        <PageHeader
          wrap="wrap"
          css={{
            "@container details (width < 380px)": {
              "& > :first-child": { flexBasis: "100%" },
            },
          }}
        >
          <SearchField
            shortcut
            label="Search presets"
            value={query}
            update={setQuery}
          />
          <Button
            variant="outline"
            disabled={restoring || fetching}
            onClick={() => {
              setConfiguration(recipeStores.read())
              for (const query of queries) void query.refetch()
            }}
          >
            <RefreshCw />
            Refresh presets
          </Button>
          <Actions
            label="Preset actions"
            size="md"
            disabled={disabled}
            items={{
              "Open recipe store": props.openStores,
              "Reset launch options selection": props.reset,
            }}
          />
        </PageHeader>
      )}
      {!combined && props.notices}
      <Feedback notice={notice} />
      {pending ? (
        <Spinner
          alignSelf="center"
          role="status"
          aria-label="Loading presets"
        />
      ) : (
        <>
          {configuration.error && (
            <StateMessage role="alert" color="fg.error">
              {configuration.error}
            </StateMessage>
          )}
          {!configuration.error &&
            !hasMatches &&
            !(combined && props.hasOptions) && (
              <StateMessage color="fg.muted">
                {combined
                  ? "No matching launch options or presets."
                  : hasPresets
                    ? "No matching presets."
                    : "No presets found for this app."}
              </StateMessage>
            )}
          {stores.map(({ url, store, game, global, errors }) => (
            <Stack key={url} gap="2" overflowWrap="anywhere">
              <Text
                {...(combined ? searchResultTitle : { fontWeight: "semibold" })}
              >
                {store.name}{" "}
                <Text as="span" color="brand.emphasis">
                  {store.github.branch}
                </Text>
              </Text>
              {errors.map((error) => (
                <StateMessage key={error} role="alert" color="fg.error">
                  {error}
                </StateMessage>
              ))}
              <Stack gap="3">
                {[
                  { label: "Game presets", items: game },
                  { label: "Global presets", items: global },
                ].map(
                  ({ label, items }) =>
                    !!items.length && (
                      <Stack
                        as="section"
                        aria-label={label}
                        key={label}
                        gap="2"
                      >
                        <Text fontSize="sm" color="fg.muted">
                          {label}
                        </Text>
                        {items.map(({ preset, selected }) => (
                          <HStack
                            bg="bg.muted"
                            rounded="8px"
                            borderWidth="1px"
                            px="4"
                            py="2"
                            key={preset.key}
                          >
                            <Stack gap="1" flex="1" minW="0" fontSize="sm">
                              <HStack fontWeight="semibold">
                                {preset.name}
                                {selected && (
                                  <CircleCheck
                                    size={16}
                                    role="img"
                                    aria-label="Preset selected"
                                    color="var(--dlo-accent)"
                                  />
                                )}
                              </HStack>
                              {preset.description && (
                                <Text color="fg.muted">
                                  {preset.description}
                                </Text>
                              )}
                              <Author author={preset.author} />
                            </Stack>
                            <Button
                              aria-label={"Use " + preset.name}
                              disabled={disabled}
                              onClick={() => setPreset(preset)}
                            >
                              Use
                            </Button>
                          </HStack>
                        ))}
                      </Stack>
                    ),
                )}
              </Stack>
            </Stack>
          ))}
        </>
      )}
      {preset && (
        <PresetDialog
          session={session}
          disabled={disabled}
          preset={preset}
          notify={notify}
          close={() => setPreset(undefined)}
        />
      )}
    </>
  )
}
