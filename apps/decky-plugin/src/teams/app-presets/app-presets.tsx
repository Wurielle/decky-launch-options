import { fetchNoCors } from "@decky/api"
import {
  DialogBody,
  DialogButton,
  DialogButtonPrimary,
  DialogFooter,
  DialogHeader,
  Field,
  Focusable,
  ModalRoot,
  Navigation,
  showModal,
  SteamSpinner,
} from "@decky/ui"
import { useQueries, useQuery } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { FaCheckCircle } from "react-icons/fa"
import { ActionMenuButton } from "../../components/action-menu-button"
import { importRecipe } from "../../components/batch-add-launch-options"
import { LabeledDivider } from "../../components/labeled-divider"
import {
  LaunchOptionControl,
  LaunchOptionControls,
  LaunchOptionFocusList,
} from "../../components/launch-option-focus"
import { ModalScrollContent } from "../../components/modal-scroll-content"
import { StateMessage } from "../../components/state-message"
import { TabLoading } from "../../components/tab-loading"
import { usePresetSettings } from "./use-preset-settings"
import { PluginProvider } from "../../components/plugin-provider"
import { presetRestorationKey } from "../../queries/preset-persistence"
import { routes } from "launch-options-core/shared"
import { recipeStores } from "../../adapters/decky/recipe-store"
import {
  createPresetController,
  presetCatalogQuery,
  presetList,
  presetQueries,
  presetRestorationQuery,
} from "./workflow"
import type { AppPreset } from "./model"

function PresetAuthor({ author }: { author: string }) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        fontSize: 14,
        fontWeight: 400,
        color: "#b8bcbf",
      }}
    >
      {author.toLowerCase() === "wurielle" && (
        <FaCheckCircle role="img" aria-label="Verified author" />
      )}
      {author}
    </span>
  )
}

function PresetLoading({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      style={{
        flex: 1,
        minHeight: 64,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <SteamSpinner
        background="transparent"
        style={{ width: 64, height: 64 }}
      />
    </div>
  )
}

export function AppPresets({
  appid,
  onReset,
}: {
  appid: string
  onReset: () => void
}) {
  const { settings, loading, queryClient, toProfileKey, services } =
    usePresetSettings()
  const restoring = useQuery(
    presetRestorationQuery(presetRestorationKey, services.presetPersistence),
    queryClient,
  ).isPending
  const [configuration, setConfiguration] = useState(recipeStores.read)
  const dialog = useRef<{ Close: () => void } | null>(null)
  const operation = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      operation.current?.abort()
      dialog.current?.Close()
    },
    [appid],
  )
  const queries = useQueries(
    {
      queries: presetQueries(
        configuration.stores,
        appid,
        fetchNoCors,
        restoring,
      ),
    },
    queryClient,
  )
  const { stores, pending, fetching } = presetList(
    configuration.stores,
    appid,
    queries,
    restoring,
    settings,
    toProfileKey(appid),
  )

  return (
    <LaunchOptionFocusList
      style={{
        display: "flex",
        flexDirection: "column",
        minHeight: "100%",
      }}
    >
      <Field childrenLayout="inline" childrenContainerWidth="max">
        <LaunchOptionControls style={{ width: "100%" }}>
          <LaunchOptionControl control="value" style={{ flex: 1, minWidth: 0 }}>
            <DialogButton
              style={{ width: "100%" }}
              disabled={restoring || fetching}
              onClick={() => {
                setConfiguration(recipeStores.read())
                for (const query of queries) void query.refetch()
              }}
            >
              Refresh presets
            </DialogButton>
          </LaunchOptionControl>
          <LaunchOptionControl control="actions">
            <ActionMenuButton
              label="Preset actions"
              disabled={loading}
              actions={[
                {
                  label: "Open recipe store",
                  onSelected: () => Navigation.Navigate(routes.recipeStores()),
                },
                {
                  label: "Reset launch options selection",
                  onSelected: onReset,
                },
              ]}
            />
          </LaunchOptionControl>
        </LaunchOptionControls>
      </Field>
      {pending ? (
        <TabLoading label="Loading presets" />
      ) : (
        <>
          {configuration.error && (
            <StateMessage role="alert">{configuration.error}</StateMessage>
          )}
          {!stores.length && !configuration.error && (
            <StateMessage>No presets found for this app.</StateMessage>
          )}
          {stores.map(({ url, store, game, global, errors }) => {
            const sections = [
              { label: "Game presets", presets: game },
              { label: "Global presets", presets: global },
            ].filter((section) => section.presets.length > 0)
            return (
              <div key={url}>
                <div style={{ marginTop: "16px" }}>
                  <strong>
                    {store.name}
                    <span
                      style={{
                        marginLeft: 6,
                        color: "oklch(80.9% 0.105 251.813)",
                      }}
                    >
                      {store.github.branch}
                    </span>
                  </strong>
                </div>
                {errors.map((error, index) => (
                  <StateMessage role="alert" key={index}>
                    {error}
                  </StateMessage>
                ))}
                {sections.map((section) => (
                  <section key={section.label} aria-label={section.label}>
                    <LabeledDivider label={section.label} />
                    {section.presets.map(({ preset, selected }) => {
                      return (
                        <Field
                          key={preset.key}
                          childrenLayout="inline"
                          label={
                            <span
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 6,
                              }}
                            >
                              {preset.name}
                              {selected && (
                                <FaCheckCircle
                                  role="img"
                                  aria-label="Preset selected"
                                  style={{ color: "#a4d007" }}
                                />
                              )}
                            </span>
                          }
                          description={
                            <span
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: 4,
                              }}
                            >
                              {preset.description && (
                                <span>{preset.description}</span>
                              )}
                              <PresetAuthor author={preset.author} />
                            </span>
                          }
                        >
                          <DialogButton
                            aria-label={`Use ${preset.name}`}
                            disabled={loading}
                            onClick={() => {
                              operation.current?.abort()
                              operation.current = new AbortController()
                              const modal = showModal(
                                <PluginProvider services={services}>
                                  <PresetDialog
                                    preset={preset}
                                    signal={operation.current.signal}
                                    onClose={() => modal.Close()}
                                  />
                                </PluginProvider>,
                              )
                              dialog.current = modal
                            }}
                          >
                            Use
                          </DialogButton>
                        </Field>
                      )
                    })}
                  </section>
                ))}
              </div>
            )
          })}
        </>
      )}
    </LaunchOptionFocusList>
  )
}

export function PresetDialog({
  preset,
  signal,
  onClose,
}: {
  preset: AppPreset
  signal: AbortSignal
  onClose: () => void
}) {
  const inputs = usePresetSettings()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [controller] = useState(() => createPresetController(setBusy, setError))
  const applyButtonRef = useRef<HTMLDivElement>(null)
  const reviewButtonRef = useRef<HTMLDivElement>(null)
  useEffect(() => controller.attach(signal), [controller, signal])
  const catalog = useQuery(
    presetCatalogQuery(preset, inputs.settings, fetchNoCors),
    inputs.queryClient,
  )
  const api = controller.connect(
    preset,
    inputs,
    catalog.data ?? [],
    (recipe, options) => importRecipe(recipe, inputs.services, options),
    onClose,
  )
  const { items, hasMissing, missingRecipes, unavailableRecipeIds } = api
  const firstAvailableRecipeId = missingRecipes[0]?.id
  return (
    <ModalRoot onCancel={api.close} bAllowFullSize>
      <Focusable flow-children="column">
        <DialogHeader
          style={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 12,
          }}
        >
          <span>{preset.name} Preset</span>
          <PresetAuthor author={preset.author} />
        </DialogHeader>
        <DialogBody
          style={{
            textAlign: "left",
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          <ModalScrollContent
            onFocusNext={() =>
              (reviewButtonRef.current ?? applyButtonRef.current)?.focus()
            }
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {preset.description && (
                <p style={{ margin: "0 0 12px", fontSize: 16 }}>
                  {preset.description}
                </p>
              )}
              {preset.notes.length > 0 && (
                <>
                  <div>Notes:</div>
                  <ul
                    aria-label="Preset notes"
                    style={{
                      margin: "0 0 12px",
                      paddingLeft: 24,
                      lineHeight: 1.5,
                    }}
                  >
                    {preset.notes.map((note, index) => (
                      <li key={index} style={{ whiteSpace: "pre-line" }}>
                        {note}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {preset.launchOptions.length > 0 && (
                <>
                  <div>Launch options:</div>
                  <ul
                    aria-label="Preset launch options"
                    style={{
                      margin: "0 0 12px",
                      paddingLeft: 24,
                      lineHeight: 1.5,
                    }}
                  >
                    {items.map(({ reference, option, missing, skipped }) => {
                      return (
                        <li key={JSON.stringify(reference)}>
                          {option?.name || reference.launchOptionId}
                          {option?.valueName ? ` (${option.valueName})` : ""}
                          {missing && <span> — Not imported</span>}
                          {skipped && <span> — Skipped</span>}
                        </li>
                      )
                    })}
                  </ul>
                </>
              )}
            </div>
            {api.validationError && (
              <StateMessage role="alert">{`${api.validationError} Resolve this before adding recipes or applying the preset.`}</StateMessage>
            )}
            {hasMissing && !api.validationError && (
              <div
                style={{ display: "flex", flexDirection: "column", gap: 12 }}
              >
                <div>
                  Some launch options have not been imported yet. Add their
                  corresponding recipes to import them.
                </div>
                {catalog.isFetching && (
                  <PresetLoading label="Loading referenced recipes" />
                )}
                {!catalog.isFetching && unavailableRecipeIds.length > 0 && (
                  <div>
                    <div>Recipes unavailable:</div>
                    <ul
                      aria-label="Unavailable recipes"
                      style={{ margin: 0, paddingLeft: 24, lineHeight: 1.5 }}
                    >
                      {unavailableRecipeIds.map((recipeId) => (
                        <li key={recipeId}>{recipeId}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
            {hasMissing && catalog.error && (
              <StateMessage role="alert">{catalog.error.message}</StateMessage>
            )}
            {error && <StateMessage role="alert">{error}</StateMessage>}
          </ModalScrollContent>
          {missingRecipes.length > 0 && (
            <Focusable
              flow-children="column"
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 10,
                marginTop: 12,
              }}
            >
              {missingRecipes.map((recipe) => (
                <DialogButton
                  ref={
                    recipe.id === firstAvailableRecipeId
                      ? reviewButtonRef
                      : undefined
                  }
                  key={recipe.id}
                  disabled={busy || api.disabled}
                  onClick={() => void api.review(recipe)}
                >{`Add ${recipe.name} recipe`}</DialogButton>
              ))}
            </Focusable>
          )}
        </DialogBody>
        <DialogFooter style={{ paddingTop: 24 }}>
          <Focusable
            flow-children="column"
            style={{ display: "flex", flexDirection: "column", gap: 10 }}
          >
            <DialogButtonPrimary
              style={{ flex: 1 }}
              ref={applyButtonRef}
              disabled={busy || api.disabled}
              onClick={() => void api.apply()}
            >
              {hasMissing ? "Apply preset anyway" : "Apply preset"}
            </DialogButtonPrimary>
            <DialogButton style={{ flex: 1 }} onClick={api.close}>
              Close
            </DialogButton>
          </Focusable>
        </DialogFooter>
      </Focusable>
    </ModalRoot>
  )
}
