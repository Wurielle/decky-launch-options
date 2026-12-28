import { Box, Button, HStack, Stack, Text } from "@chakra-ui/react"
import { useMachine } from "@zag-js/react"
import {
  connectRecipeImport,
  recipeImportMachine,
} from "launch-options-core/machines"
import type { RecipeImportSave } from "launch-options-core/machines/recipe-import"
import type { SettingsService } from "launch-options-core/settings-service"
import type { Notification } from "launch-options-core/adapters"
import type { Recipe } from "launch-options-core/shared"
import { Globe } from "lucide-react"
import { useState, useEffect, type ReactNode } from "react"
import { Modal, Confirmation } from "../option-dialog"
import { StateMessage } from "../state-message"

export function Feedback({ notice }: { notice?: Notification }) {
  if (!notice) return null
  const error = notice.tone === "error"
  return (
    <StateMessage
      role={error ? "alert" : "status"}
      color={error ? "fg.error" : "fg"}
    >
      {[notice.title, notice.body].filter(Boolean).join(". ")}
    </StateMessage>
  )
}

interface Review {
  recipe: Recipe
  save?: RecipeImportSave
  signal: AbortSignal
  finish: (accepted: boolean) => void
}

export function useReview(
  settings: SettingsService,
  notify: (notice: Notification) => void,
) {
  const [review, setReview] = useState<Review>()
  useEffect(() => () => review?.finish(false), [review])
  function open(
    recipe: Recipe,
    options?: { save: RecipeImportSave; signal: AbortSignal },
  ) {
    return new Promise<boolean>((resolve) => {
      if (options?.signal.aborted) return resolve(false)
      const lifecycle = new AbortController()
      const abort = () => finish(false)
      const finish = (accepted: boolean) => {
        if (lifecycle.signal.aborted) return
        options?.signal.removeEventListener("abort", abort)
        lifecycle.abort()
        setReview((current) =>
          current?.signal === lifecycle.signal ? undefined : current,
        )
        resolve(accepted)
      }
      options?.signal.addEventListener("abort", abort, { once: true })
      setReview({
        recipe,
        save: options?.save,
        signal: lifecycle.signal,
        finish,
      })
    })
  }
  return {
    open,
    dialog: review && (
      <RecipeReview {...review} settings={settings} notify={notify} />
    ),
  }
}

function Command({ children }: { children: ReactNode }) {
  return (
    <Box
      as="pre"
      bg="bg.control"
      borderWidth="1px"
      rounded="md"
      p="2"
      fontSize="sm"
      whiteSpace="pre-wrap"
      overflowWrap="anywhere"
    >
      {children}
    </Box>
  )
}

function RecipeReview({
  recipe,
  save,
  signal,
  finish,
  settings,
  notify,
}: Review & {
  settings: SettingsService
  notify: (notice: Notification) => void
}) {
  const [notice, setNotice] = useState<Notification>()
  const api = connectRecipeImport(
    useMachine(recipeImportMachine, {
      settings,
      initialRecipe: recipe,
      save,
      inlineResult: !!save,
      isActive: () => !signal.aborted,
      onNotify: (message) => {
        if (message.tone === "info") setNotice(message)
        else notify(message)
      },
      onSubmit: () => finish(true),
      onCancel: () => finish(false),
    }),
  )
  const pending = api.pendingConfirmation
  return (
    <Modal
      title="Decky Launch Options"
      close={api.cancel}
      cancelDisabled={api.state !== "reviewing" && api.state !== "awaitingSave"}
      actions={
        <Button disabled={!api.canSubmit} onClick={api.submit}>
          Add to Decky Launch Options
        </Button>
      }
    >
      <Text>
        An application would like to add the following {api.importItems}. Please
        review them carefully before accepting. {api.defaultWarning}
      </Text>
      <Button
        variant="outline"
        disabled={!api.canSubmit}
        onClick={api.requestAddAllWithoutReview}
      >
        Add all without review
      </Button>
      {!!api.launchOptions.length && (
        <Stack>
          <Text fontWeight="semibold">Launch options</Text>
          {api.hasGlobalOptions && (
            <HStack fontSize="sm">
              <Globe size={16} /> Enabled globally
            </HStack>
          )}
          <Stack as="ul" aria-label="Launch options to add">
            {api.launchOptions.map((option, i) => (
              <Stack as="li" key={i} gap="1" overflowWrap="anywhere">
                <HStack fontWeight="semibold">
                  {option.name}
                  {option.valueName ? " (" + option.valueName + ")" : ""}
                  {option.enableGlobally && (
                    <Globe role="img" aria-label="Enable globally" size={16} />
                  )}
                </HStack>
                {option.on || option.off ? (
                  (["on", "off"] as const).map(
                    (key) =>
                      option[key] && (
                        <Box key={key}>
                          <Text color="fg.muted">
                            {key === "on" ? "On command" : "Off command"}
                          </Text>
                          <Command>{option[key]}</Command>
                        </Box>
                      ),
                  )
                ) : (
                  <Text>(Empty)</Text>
                )}
              </Stack>
            ))}
          </Stack>
        </Stack>
      )}
      {!!api.environmentVariableMerges.length && (
        <Stack>
          <Text fontWeight="semibold">Environment variable merges</Text>
          <Stack as="ul" aria-label="Environment variable merges to add">
            {api.environmentVariableMerges.map((merge, i) => (
              <Stack as="li" key={i} gap="1" overflowWrap="anywhere">
                <Text fontWeight="semibold">{merge.name}</Text>
                <Text color="fg.muted">Delimiter</Text>
                <Command>{JSON.stringify(merge.delimiter)}</Command>
              </Stack>
            ))}
          </Stack>
        </Stack>
      )}
      {api.error && (
        <StateMessage role="alert" color="fg.error">
          {api.error}
        </StateMessage>
      )}
      <Feedback notice={notice} />
      {pending && (
        <Confirmation api={api} title={pending.title} action="Add all">
          {pending.description}
        </Confirmation>
      )}
    </Modal>
  )
}
