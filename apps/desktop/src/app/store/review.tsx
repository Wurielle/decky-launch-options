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
import { useState, useEffect } from "react"
import { Modal, Confirmation } from "../option-dialog"
import { StateMessage } from "../state-message"
import { supportsDesktopRecipe } from "./catalog"

export function useStoreFeedback(toast: (notice: Notification) => void) {
  const [notice, setNotice] = useState<Notification>()
  function notify(message: Notification) {
    if (message.tone === "success") {
      setNotice(undefined)
      toast(message)
    } else setNotice(message)
  }
  return { notice, setNotice, notify }
}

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
      if (options?.signal.aborted || !supportsDesktopRecipe(recipe))
        return resolve(false)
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

function ReviewField({ label, value }: { label: string; value: string }) {
  return (
    <Stack gap="1">
      <Text color="fg.muted">{label}</Text>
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
        {value}
      </Box>
    </Stack>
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
      title="Launch Options"
      close={api.cancel}
      cancelDisabled={api.state !== "reviewing" && api.state !== "awaitingSave"}
      actions={
        <Button disabled={!api.canSubmit} onClick={api.submit}>
          Add to Launch Options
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
      <Stack gap="6">
        {!!api.launchOptions.length && (
          <Stack gap="4">
            <HStack wrap="wrap" gap="2" rowGap="1">
              <Text textStyle="md" fontWeight="semibold">
                Launch options
              </Text>
              {api.hasGlobalOptions && (
                <HStack ms="auto" fontSize="sm">
                  <Globe size={16} /> Enabled globally
                </HStack>
              )}
            </HStack>
            <Stack as="ul" gap="4" aria-label="Launch options to add">
              {api.launchOptions.map((option, i) => (
                <Stack as="li" key={i} gap="2" overflowWrap="anywhere">
                  <HStack fontWeight="semibold">
                    {option.name}
                    {option.valueName ? " (" + option.valueName + ")" : ""}
                    {option.enableGlobally && (
                      <Globe
                        role="img"
                        aria-label="Enable globally"
                        size={16}
                      />
                    )}
                  </HStack>
                  {option.on || option.off ? (
                    <Stack gap="4">
                      {option.on && (
                        <ReviewField label="On command" value={option.on} />
                      )}
                      {option.off && (
                        <ReviewField label="Off command" value={option.off} />
                      )}
                    </Stack>
                  ) : (
                    <Text>(Empty)</Text>
                  )}
                </Stack>
              ))}
            </Stack>
          </Stack>
        )}
        {!!api.environmentVariableMerges.length && (
          <Stack gap="4">
            <Text textStyle="md" fontWeight="semibold">
              Environment variable merges
            </Text>
            <Stack
              as="ul"
              gap="4"
              aria-label="Environment variable merges to add"
            >
              {api.environmentVariableMerges.map((merge, i) => (
                <Stack as="li" key={i} gap="2" overflowWrap="anywhere">
                  <Text fontWeight="semibold">{merge.name}</Text>
                  <ReviewField
                    label="Delimiter"
                    value={JSON.stringify(merge.delimiter)}
                  />
                </Stack>
              ))}
            </Stack>
          </Stack>
        )}
      </Stack>
      {api.error && (
        <StateMessage role="alert" color="fg.error">
          {api.error}
        </StateMessage>
      )}
      {api.state === "awaitingSave" && <Feedback notice={notice} />}
      {pending && (
        <Confirmation api={api} title={pending.title} action="Add all">
          {pending.description}
        </Confirmation>
      )}
    </Modal>
  )
}
