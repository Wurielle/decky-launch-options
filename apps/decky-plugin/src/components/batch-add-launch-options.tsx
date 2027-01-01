import type { PluginServices } from "../stores"
import { useMachine } from "@zag-js/react"
import {
  connectRecipeImport,
  recipeImportMachine,
} from "launch-options-core/machines"
import { StateMessage } from "./state-message"
import type {
  RecipeImportSave,
  RecipeInput,
} from "launch-options-core/machines/recipe-import"
import {
  supportsRecipeEnvironment,
  type LaunchOption,
  type Recipe,
} from "launch-options-core/shared"
import { useRef } from "react"
import {
  DialogBody,
  DialogButton,
  DialogButtonPrimary,
  DialogFooter,
  DialogHeader,
  Focusable,
  ModalRoot,
  showModal,
} from "@decky/ui"
import { FaGlobe } from "react-icons/fa"
import { deckyRecipePlatform } from "../utils/recipe-environment"
import { PluginProvider, usePlugin, useConfirmation } from "./plugin-provider"
import { ModalScrollContent } from "./modal-scroll-content"

function canReview(input: RecipeInput) {
  return (
    Array.isArray(input) ||
    supportsRecipeEnvironment(input, "decky", deckyRecipePlatform)
  )
}

export function BatchAddLaunchOptions({
  initialRecipe,
  onSubmit,
  onCancel,
  save,
  signal,
}: {
  save?: RecipeImportSave
  signal?: AbortSignal
  initialRecipe: RecipeInput
  onSubmit: () => void
  onCancel: () => void
}) {
  const { settings, onNotify } = usePlugin()
  const api = connectRecipeImport(
    useMachine(recipeImportMachine, {
      settings,
      onNotify,
      inlineResult: !!save,
      save,
      isActive: () => !signal?.aborted,
      initialRecipe,
      onSubmit,
      onCancel,
    }),
  )
  const { launchOptions, environmentVariableMerges, importItems } = api
  // Event senders can still mutate the recipe while either dialog is open.
  const ifSupported = (action: () => void) => () =>
    canReview(initialRecipe) ? action() : onCancel()
  useConfirmation(
    { ...api, confirm: ifSupported(api.confirm) },
    api.pendingConfirmation
      ? {
          title: api.pendingConfirmation.title,
          description: api.pendingConfirmation.description,
          okText: "Add all",
          cancelText: "Cancel",
        }
      : null,
    signal,
  )
  const addButtonRef = useRef<HTMLDivElement>(null)
  const addWithoutReviewButtonRef = useRef<HTMLDivElement>(null)

  return (
    <ModalRoot
      onCancel={api.pendingConfirmation ? onCancel : api.cancel}
      bAllowFullSize
    >
      <Focusable flow-children="column">
        <DialogHeader>Launch Options</DialogHeader>
        <p style={{ margin: "0 0 12px", fontSize: 16 }}>
          An application would like to add the following {importItems}. Please
          review them carefully before accepting. {api.defaultWarning}
        </p>
        <DialogButton
          ref={addWithoutReviewButtonRef}
          preferredFocus
          disabled={!api.canSubmit}
          style={{ marginBottom: 12 }}
          onClick={ifSupported(api.requestAddAllWithoutReview)}
        >
          Add all without review
        </DialogButton>
        <ModalScrollContent
          autoFocus={false}
          onFocusPrevious={() => addWithoutReviewButtonRef.current?.focus()}
          onFocusNext={() => addButtonRef.current?.focus()}
        >
          <DialogBody>
            {launchOptions.length > 0 && (
              <>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 16,
                    marginBottom: 0,
                  }}
                >
                  <h3 style={{ margin: 0, fontSize: 16, flexShrink: 0 }}>
                    Launch options
                  </h3>
                  <hr
                    style={{
                      flex: 1,
                      minWidth: 16,
                      margin: 0,
                      border: 0,
                      borderTop: "1px solid #3d4450",
                    }}
                  />
                  {api.hasGlobalOptions && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        flexShrink: 0,
                        fontSize: 14,
                        color: "#b8bcbf",
                      }}
                    >
                      <FaGlobe
                        aria-hidden="true"
                        style={{ color: "#66c0f4" }}
                      />
                      Enabled globally
                    </div>
                  )}
                </div>
                <div role="list" aria-label="Launch options to add">
                  {launchOptions.map((launchOption, index) => (
                    <div
                      key={index}
                      role="listitem"
                      style={{
                        padding: "10px 0",
                        borderBottom:
                          index < launchOptions.length - 1
                            ? "1px solid #3d4450"
                            : undefined,
                        minWidth: 0,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "baseline",
                          gap: 8,
                          fontSize: 18,
                          fontWeight: 600,
                          overflowWrap: "anywhere",
                        }}
                      >
                        <span style={{ flex: 1, minWidth: 0 }}>
                          {launchOption.name}
                          {launchOption.valueName
                            ? ` (${launchOption.valueName})`
                            : ""}
                        </span>
                        {launchOption.enableGlobally && (
                          <FaGlobe
                            role="img"
                            aria-label="Enable globally"
                            title="Enable globally"
                            style={{ flexShrink: 0, color: "#66c0f4" }}
                          />
                        )}
                      </div>
                      {launchOption.on || launchOption.off ? (
                        <dl
                          style={{
                            display: "grid",
                            gridTemplateColumns: "minmax(0, 1fr)",
                            gap: 4,
                            margin: "6px 0 0",
                            fontSize: 16,
                            lineHeight: 1.4,
                          }}
                        >
                          {(["on", "off"] as const).map((state) =>
                            launchOption[state] ? (
                              <Command
                                key={state}
                                label={
                                  state === "on" ? "On command" : "Off command"
                                }
                                value={launchOption[state]}
                                marginTop={
                                  state === "off" && launchOption.on ? 8 : 0
                                }
                              />
                            ) : null,
                          )}
                        </dl>
                      ) : (
                        <div
                          style={{
                            marginTop: 6,
                            fontSize: 16,
                            lineHeight: 1.4,
                          }}
                        >
                          <CommandCode value="(Empty)" />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
            {environmentVariableMerges.length > 0 && (
              <section style={{ marginTop: launchOptions.length ? 16 : 0 }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 16,
                    marginBottom: 0,
                  }}
                >
                  <h3 style={{ margin: 0, fontSize: 16, flexShrink: 0 }}>
                    Environment variable merges
                  </h3>
                  <hr
                    style={{
                      flex: 1,
                      minWidth: 16,
                      margin: 0,
                      border: 0,
                      borderTop: "1px solid #3d4450",
                    }}
                  />
                </div>
                <div
                  role="list"
                  aria-label="Environment variable merges to add"
                >
                  {environmentVariableMerges.map((merge, index) => (
                    <div
                      key={index}
                      role="listitem"
                      style={{
                        padding: "10px 0",
                        borderBottom:
                          index < environmentVariableMerges.length - 1
                            ? "1px solid #3d4450"
                            : undefined,
                        minWidth: 0,
                      }}
                    >
                      <div
                        style={{
                          fontSize: 18,
                          fontWeight: 600,
                          overflowWrap: "anywhere",
                        }}
                      >
                        {merge.name}
                      </div>
                      <dl
                        style={{
                          display: "grid",
                          gridTemplateColumns: "minmax(0, 1fr)",
                          gap: 4,
                          margin: "6px 0 0",
                          fontSize: 16,
                          lineHeight: 1.4,
                        }}
                      >
                        <Command
                          label="Delimiter"
                          value={JSON.stringify(merge.delimiter)}
                        />
                      </dl>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </DialogBody>
        </ModalScrollContent>
        <DialogFooter>
          {save && api.error && (
            <StateMessage role="alert">{api.error}</StateMessage>
          )}
          <Focusable
            flow-children="column"
            style={{ display: "flex", flexDirection: "column", gap: 10 }}
          >
            <DialogButtonPrimary
              ref={addButtonRef}
              style={{ flex: 1 }}
              disabled={!api.canSubmit}
              onClick={ifSupported(api.submit)}
            >
              Add to Launch Options
            </DialogButtonPrimary>
            <DialogButton
              style={{ flex: 1 }}
              disabled={
                api.state !== "reviewing" && api.state !== "awaitingSave"
              }
              onClick={api.cancel}
            >
              Cancel
            </DialogButton>
          </Focusable>
        </DialogFooter>
      </Focusable>
    </ModalRoot>
  )
}

function Command({
  label,
  value,
  marginTop = 0,
}: {
  label: string
  value: string
  marginTop?: number
}) {
  return (
    <>
      <dt style={{ color: "#b8bcbf", whiteSpace: "nowrap", marginTop }}>
        {label}
      </dt>
      <dd style={{ margin: 0, minWidth: 0 }}>
        <CommandCode value={value} />
      </dd>
    </>
  )
}

function CommandCode({ value }: { value: string }) {
  return (
    <pre
      style={{
        margin: 0,
        padding: "8px 10px",
        background: "#171a21",
        border: "1px solid #3d4450",
        borderRadius: 4,
        fontSize: "inherit",
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
      }}
    >
      <code>{value}</code>
    </pre>
  )
}

export function batchCreateLaunchOptions(
  launchOptions: Partial<LaunchOption>[],
  services: PluginServices,
) {
  showImportDialog(launchOptions, services)
}

export function importRecipe(
  recipe: Recipe,
  services: PluginServices,
  options: { save?: RecipeImportSave; signal?: AbortSignal } = {},
) {
  return showImportDialog(recipe, services, options)
}

function showImportDialog(
  initialRecipe: RecipeInput,
  services: PluginServices,
  { save, signal }: { save?: RecipeImportSave; signal?: AbortSignal } = {},
): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted || !canReview(initialRecipe)) {
      resolve(false)
      return
    }
    const lifecycle = new AbortController()
    let finished = false
    const finish = (accepted: boolean) => {
      if (finished) return
      finished = true
      signal?.removeEventListener("abort", abort)
      // Every independently hosted shortcut confirmation belongs to this
      // review operation, including after route cancellation or completion.
      lifecycle.abort()
      modalResult.Close()
      resolve(accepted)
    }
    const abort = () => finish(false)
    const modalResult = showModal(
      <PluginProvider services={services}>
        <BatchAddLaunchOptions
          initialRecipe={initialRecipe}
          signal={lifecycle.signal}
          save={
            save
              ? async (options, merges) => {
                  // Guard the exact persistence boundary against captured callbacks.
                  if (finished || signal?.aborted) return
                  await save(options, merges)
                }
              : undefined
          }
          onSubmit={() => finish(true)}
          onCancel={() => finish(false)}
        />
      </PluginProvider>,
      undefined,
      { fnOnClose: abort },
    )
    signal?.addEventListener("abort", abort, { once: true })
  })
}
