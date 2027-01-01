import {
  Box,
  Button,
  Dialog,
  Heading,
  HStack,
  IconButton,
  chakra,
  Input,
  Portal,
  Stack,
  Switch,
  Text,
} from "@chakra-ui/react"
import { useMachine } from "@zag-js/react"
import {
  launchOptionEditorMachine,
  connectLaunchOptionEditor,
} from "launch-options-core/machines"
import { valueLabel } from "launch-options-core/machines/launch-option-editor"
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp, X } from "lucide-react"
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { Actions } from "./actions"
import { EditableChoice } from "./desktop-select"
import type { DesktopCore } from "./desktop-core"

export function Modal({
  title,
  close,
  children,
  actions,
  cancelLabel = "Cancel",
  cancelDisabled,
  focusCancel,
}: {
  cancelLabel?: string
  cancelDisabled?: boolean
  focusCancel?: boolean
  title: ReactNode
  close: () => void
  children: ReactNode
  actions?: ReactNode
}) {
  const cancel = useRef<HTMLButtonElement>(null)
  return (
    <Dialog.Root
      open
      initialFocusEl={focusCancel ? () => cancel.current : undefined}
      onOpenChange={({ open }) => {
        if (!open) close()
      }}
      placement="center"
      scrollBehavior="inside"
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content bg="bg.panel" color="fg">
            <Dialog.Header pe={actions ? undefined : "14"}>
              <Dialog.Title>{title}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap="4">{children}</Stack>
            </Dialog.Body>
            {actions ? (
              <Dialog.Footer>
                <Button
                  ref={cancel}
                  variant="outline"
                  disabled={cancelDisabled}
                  onClick={close}
                >
                  {cancelLabel}
                </Button>
                {actions}
              </Dialog.Footer>
            ) : (
              <Dialog.CloseTrigger asChild>
                <IconButton
                  aria-label="Close"
                  variant="ghost"
                  size="sm"
                  color="fg"
                >
                  <X />
                </IconButton>
              </Dialog.CloseTrigger>
            )}
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  )
}

export function Confirmation({
  api,
  title,
  children,
  action = "Delete",
}: {
  api: { confirm: () => void; cancel: () => void }
  title: string
  children: ReactNode
  action?: string
}) {
  return (
    <Modal
      title={title}
      close={api.cancel}
      focusCancel
      actions={
        <Button
          colorPalette={action === "Delete" ? "red" : undefined}
          onClick={api.confirm}
        >
          {action}
        </Button>
      }
    >
      {children}
    </Modal>
  )
}

export function Toggle({
  label,
  checked,
  change,
  disabled,
  hiddenLabel,
}: {
  label: string
  checked: boolean
  change: (value: boolean) => void
  disabled?: boolean
  hiddenLabel?: boolean
}) {
  return (
    <Switch.Root
      disabled={disabled}
      checked={checked}
      justifyContent="space-between"
      onCheckedChange={({ checked }) => change(checked)}
    >
      <Switch.HiddenInput aria-label={label} />
      {!hiddenLabel && <Switch.Label>{label}</Switch.Label>}
      <Switch.Control>
        <Switch.Thumb />
      </Switch.Control>
    </Switch.Root>
  )
}

type EditorApi = ReturnType<typeof connectLaunchOptionEditor>

function DropdownValueRow({
  api,
  index,
  onEdit,
}: {
  api: EditorApi
  index: number
  onEdit: (id: string) => void
}) {
  const item = api.siblings[index]
  const label = valueLabel(item)
  const fallback = api.fallbackControl(item)
  const up = useRef<HTMLButtonElement>(null)
  const down = useRef<HTMLButtonElement>(null)
  const moving = useRef<-1 | 1>()
  useLayoutEffect(() => {
    // Follow this value after reordering. At an edge only the opposite
    // direction is still enabled.
    if (!moving.current) return
    const direction = api.siblings[index + moving.current]
      ? moving.current
      : -moving.current
    const target = direction === -1 ? up : down
    target.current?.focus()
    moving.current = undefined
  }, [index, api.siblings])

  return (
    <HStack as="li" gap="2" p="2" bg="bg.control" rounded="md">
      <Box flex="1" minW="0" overflowWrap="anywhere">
        <Text fontSize="sm" fontWeight="semibold">
          {label}
        </Text>
        <Text
          fontSize="xs"
          fontFamily="mono"
          color={fallback.checked && item.on ? "brand.emphasis" : "fg.muted"}
        >
          {item.on || "None"}
          {fallback.requiresSelection && " · Requires explicit selection"}
        </Text>
      </Box>
      {fallback.checked && <Text fontSize="sm">Default</Text>}
      <Toggle
        hiddenLabel
        label={`Set ${label} as fallback value`}
        checked={fallback.checked}
        disabled={fallback.disabled}
        change={(value) => api.setFallback(item.id, value)}
      />
      {([-1, 1] as const).map((direction) => (
        <IconButton
          key={direction}
          ref={direction === -1 ? up : down}
          variant="outline"
          aria-label={`Move ${label} ${direction === -1 ? "up" : "down"}`}
          disabled={!api.siblings[index + direction]}
          onClick={() => {
            moving.current = direction
            api.moveValue(item.id, direction)
          }}
        >
          {direction === -1 ? <ArrowUp /> : <ArrowDown />}
        </IconButton>
      ))}
      <Actions
        inDialog
        size="md"
        label={`${label} value actions`}
        items={{
          Edit: () => {
            if (api.canEditValue(item.id)) onEdit(item.id)
          },
          Duplicate: () => api.duplicateValue(item.id),
          Remove: () => api.requestDeleteValue(item.id),
        }}
      />
    </HStack>
  )
}

type Props = {
  session: Pick<DesktopCore, "settings" | "onNotify">
  id?: string
  group?: string
  global?: boolean
  close: () => void
  individual?: boolean
  deleted?: () => void
}
export function OptionDialog(props: Props) {
  return <OptionForm {...props} />
}

export function InlineOptionForm(
  props: Pick<Props, "session" | "id"> & { visible?: boolean },
) {
  return <OptionForm {...props} individual />
}

function OptionForm({
  session,
  id,
  group,
  global,
  close,
  visible = true,
  individual = false,
  deleted,
}: Omit<Props, "close"> & { close?: () => void; visible?: boolean }) {
  const [child, setChild] = useState<string>()
  const prefix = useId()
  const [invalidPriority, setInvalidPriority] = useState(false)
  const service = useMachine(launchOptionEditorMachine, {
    settings: session.settings,
    onNotify: session.onNotify,
    ...(id
      ? {
          mode: "edit" as const,
          launchOptionId: id,
          deleteByValueId: !individual,
          syncCommonFields: !individual,
          commonOnly: !individual,
          onDelete: () => {
            deleted?.()
            close?.()
          },
        }
      : {
          mode: "create" as const,
          defaultValue: close ? { group, enableGlobally: global } : undefined,
          onSubmit: close,
        }),
  })
  const api = connectLaunchOptionEditor(service)
  const { data, pendingConfirmation: prompt } = api
  if (!visible || !data) return null
  function stepPriority(delta: number) {
    if (invalidPriority || api.submitting) return
    const current = Number(api.priorityInput)
    const next = current + delta
    // Keep decimal steps such as -0.9 + 1 free of floating-point noise.
    const fraction = String(current).split(".")[1]
    api.setPriorityInput(
      fraction && !fraction.includes("e")
        ? String(Number(next.toFixed(fraction.length)))
        : String(next),
    )
  }
  const examples = {
    name: "E.g.: Debug logging",
    on: "E.g.: LOG_LEVEL=debug %command%",
    off: "E.g.: LOG_LEVEL=info %command%",
    valueName: "E.g.: Version 7",
  }
  function input(label: string, key: "name" | "on" | "off" | "valueName") {
    return (
      <Box as="label" fontSize="sm">
        {label}
        <Input
          placeholder={close ? undefined : examples[key]}
          mt="1"
          bg="bg.control"
          disabled={api.submitting}
          value={data![key]}
          onChange={(event) => api.setField(key, event.target.value)}
        />
      </Box>
    )
  }
  const submit = id ? undefined : (
    <Button disabled={!api.canSubmit || invalidPriority} onClick={api.submit}>
      Add launch option
    </Button>
  )
  const fields = (
    <>
      <Toggle
        label="Enable globally"
        checked={api.enableGlobally}
        disabled={api.submitting}
        change={(value) => api.setField("enableGlobally", value)}
      />
      {input("Name", "name")}
      {!api.hidePerValue && (
        <>
          {input("On command", "on")}
          {input("Off command", "off")}
        </>
      )}
      <Button
        variant="outline"
        gap="2"
        aria-expanded={api.showAdvanced}
        onClick={() => {
          setInvalidPriority(false)
          api.toggleAdvanced()
        }}
      >
        Advanced
        {api.showAdvanced ? (
          <ChevronUp aria-hidden />
        ) : (
          <ChevronDown aria-hidden />
        )}
      </Button>
      {api.showAdvanced && (
        <>
          <EditableChoice
            label="Group"
            inDialog={!!close}
            choices={api.groupOptions}
            value={data.group}
            onChange={(value) => api.setField("group", value)}
            disabled={api.submitting}
          />
          <EditableChoice
            label="Value ID"
            inDialog={!!close}
            choices={api.valueIdOptions}
            value={data.valueId}
            onChange={(value) => api.setField("valueId", value)}
            onBlur={api.blurValueId}
            disabled={api.submitting}
          />
          {!api.hidePerValue && (
            <>
              <Stack gap="1">
                {input("Value Name", "valueName")}
                {!close && (
                  <Text fontSize="sm" color="fg.muted">
                    Display name shown in the dropdown
                  </Text>
                )}
              </Stack>
              <Stack gap="1">
                <Toggle
                  label="Set as fallback value"
                  disabled={api.fallbackControl(data).disabled}
                  checked={api.fallbackControl(data).checked}
                  change={(value) => api.setField("fallbackValue", value)}
                />
                {api.fallbackControl(data).requiresSelection ? (
                  <Text fontSize="sm" color="fg.muted">
                    This preset value requires explicit selection and cannot be
                    a fallback.
                  </Text>
                ) : (
                  <Text fontSize="sm" color="fg.muted">
                    {data.valueId
                      ? "Selected by default in the dropdown when no other value is chosen"
                      : "Enter a Value ID to set a dropdown fallback."}
                  </Text>
                )}
              </Stack>
            </>
          )}
          <Box fontSize="sm">
            <label htmlFor={prefix + "priority"}>Priority</label>
            {!close && (
              <Text color="fg.muted">
                Higher values run first; negative values run closer to %command%
              </Text>
            )}
            <Box mt="1" position="relative">
              <Input
                id={prefix + "priority"}
                type="number"
                placeholder={close ? undefined : "0"}
                step="any"
                pe="12"
                css={{
                  appearance: "textfield",
                  "&::-webkit-inner-spin-button, &::-webkit-outer-spin-button":
                    {
                      appearance: "none",
                      margin: 0,
                    },
                }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                    event.preventDefault()
                    stepPriority(event.key === "ArrowUp" ? 1 : -1)
                  }
                }}
                value={invalidPriority ? "" : api.priorityInput}
                disabled={api.submitting}
                aria-invalid={invalidPriority || undefined}
                aria-describedby={
                  invalidPriority ? prefix + "priority-error" : undefined
                }
                onInput={({ currentTarget: field }) => {
                  // Both a partial number (e.g. "-") and a cleared input expose
                  // an empty value. Only a deliberate clear should reset to zero.
                  setInvalidPriority(field.validity.badInput)
                  if (
                    invalidPriority &&
                    !field.validity.badInput &&
                    !field.value
                  )
                    api.setPriorityInput("")
                }}
                onChange={({ currentTarget: field }) => {
                  if (!field.validity.badInput)
                    api.setPriorityInput(field.value)
                }}
                onBlur={api.blurPriority}
              />
              <Stack
                position="absolute"
                insetEnd="1px"
                insetY="1px"
                w="10"
                gap="0"
                roundedEnd="sm"
                overflow="hidden"
              >
                {[1, -1].map((delta) => (
                  <chakra.button
                    key={delta}
                    type="button"
                    aria-label={
                      delta > 0 ? "Increase priority" : "Decrease priority"
                    }
                    disabled={invalidPriority || api.submitting}
                    onClick={() => stepPriority(delta)}
                    display="grid"
                    placeItems="center"
                    h="50%"
                    borderStartWidth="1px"
                    borderTopWidth={delta < 0 ? "1px" : "0"}
                    cursor="pointer"
                    _hover={{ bg: "bg.emphasized" }}
                    _active={{ bg: "bg.active" }}
                    _disabled={{ opacity: 0.5, cursor: "not-allowed" }}
                  >
                    {delta > 0 ? (
                      <ChevronUp size={16} />
                    ) : (
                      <ChevronDown size={16} />
                    )}
                  </chakra.button>
                ))}
              </Stack>
            </Box>
            {invalidPriority && (
              <Text
                role="alert"
                id={prefix + "priority-error"}
                color="fg.error"
                mt="1"
                overflowWrap="anywhere"
              >
                Enter a valid number or clear the field.
              </Text>
            )}
          </Box>
        </>
      )}
      {api.hidePerValue && (
        <Stack gap="2">
          <Heading size="sm" id={prefix + "values"}>
            Dropdown values
          </Heading>
          <Stack as="ul" gap="2" aria-labelledby={prefix + "values"}>
            {api.siblings.map((item, index) => (
              <DropdownValueRow
                key={item.id}
                api={api}
                index={index}
                onEdit={setChild}
              />
            ))}
          </Stack>
        </Stack>
      )}
      {(api.canDelete || (!close && id)) && (
        <Button
          disabled={!api.canDelete}
          colorPalette="red"
          variant="plain"
          onClick={api.requestDelete}
        >
          {api.deleteGroup ? "Remove launch options" : "Remove launch option"}
        </Button>
      )}
      {child && (
        <OptionDialog
          session={session}
          id={child}
          individual
          deleted={api.valueDeleted}
          close={() => setChild(undefined)}
        />
      )}
      {prompt &&
        (prompt.type === "globalEnable" ? (
          <Confirmation api={api} title="Enable globally" action="Confirm">
            {prompt.createValueId
              ? `Creating this value will make it the global default for "${prompt.createValueId}" and clear all per-app selections for that dropdown. Continue?`
              : "This will clear all per-app selections for this launch option. Do you want to continue?"}
          </Confirmation>
        ) : (
          <Confirmation
            api={api}
            title={
              prompt.type === "delete" && prompt.deleteGroup
                ? "Remove launch options"
                : "Remove launch option"
            }
            action="Confirm"
          >
            {prompt.type === "deleteValue" ||
            (prompt.valueId && !prompt.deleteGroup)
              ? `Do you want to remove the "${prompt.name}" dropdown value?`
              : prompt.deleteGroup
                ? `Do you want to remove ${prompt.ids.length} launch option${prompt.ids.length === 1 ? "" : "s"}?`
                : `Do you want to remove the "${prompt.name}" launch option?`}
          </Confirmation>
        ))}
    </>
  )
  if (!close)
    return (
      <Stack gap="4">
        {fields}
        {submit}
      </Stack>
    )
  return (
    <Modal
      title={
        individual
          ? "Edit dropdown value"
          : id
            ? "Edit launch option"
            : "Add launch option"
      }
      close={close}
      actions={submit}
    >
      {fields}
    </Modal>
  )
}
