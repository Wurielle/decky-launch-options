import {
  Box,
  Button,
  Dialog,
  HStack,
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
import { useId, useState, type ReactNode } from "react"
import type { DesktopCore } from "./desktop-core"

export function Modal({
  title,
  close,
  children,
  actions,
}: {
  title: string
  close: () => void
  children: ReactNode
  actions?: ReactNode
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={({ open }) => {
        if (!open) close()
      }}
      placement="center"
      scrollBehavior="inside"
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content bg="#182437" color="#f3f8fc">
            <Dialog.Header>
              <Dialog.Title>{title}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap="4">{children}</Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <Button variant="outline" onClick={close}>
                {actions ? "Cancel" : "Done"}
              </Button>
              {actions}
            </Dialog.Footer>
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
      actions={
        <Button
          colorPalette={action === "Delete" ? "red" : "blue"}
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
      colorPalette="blue"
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

type Props = {
  session: DesktopCore
  id?: string
  group?: string
  global?: boolean
  close: () => void
  individual?: boolean
  deleted?: () => void
}
export function OptionDialog({
  session,
  id,
  group,
  global,
  close,
  individual = false,
  deleted,
}: Props) {
  const [child, setChild] = useState<string>()
  const prefix = useId()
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
            close()
          },
        }
      : {
          mode: "create" as const,
          defaultValue: { group, enableGlobally: global },
          onSubmit: close,
        }),
  })
  const api = connectLaunchOptionEditor(service)
  const { data, pendingConfirmation: prompt } = api
  if (!data) return null
  function input(
    label: string,
    key: "name" | "on" | "off" | "group" | "valueId" | "valueName",
    choices?: string[],
  ) {
    return (
      <Box as="label" fontSize="sm">
        {label}
        <Input
          mt="1"
          bg="#0d1928"
          disabled={api.submitting}
          value={data![key]}
          onChange={(event) => api.setField(key, event.target.value)}
          list={choices ? prefix + key : undefined}
          onBlur={key === "valueId" ? api.blurValueId : undefined}
        />
        {choices && (
          <datalist id={prefix + key}>
            {choices.map((value) => (
              <option key={value} value={value} />
            ))}
          </datalist>
        )}
      </Box>
    )
  }
  return (
    <Modal
      title={id ? "Edit launch option" : "Add launch option"}
      close={close}
      actions={
        id ? undefined : (
          <Button
            colorPalette="blue"
            disabled={!api.canSubmit}
            onClick={api.submit}
          >
            Add launch option
          </Button>
        )
      }
    >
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
        aria-expanded={api.showAdvanced}
        onClick={api.toggleAdvanced}
      >
        Advanced
      </Button>
      {api.showAdvanced && (
        <>
          {input("Group", "group", api.groupOptions)}
          {input("Value ID", "valueId", api.valueIdOptions)}
          {!api.hidePerValue && (
            <>
              {input("Value Name", "valueName")}
              <Toggle
                label="Set as fallback value"
                disabled={!data.valueId || api.submitting}
                checked={data.fallbackValue}
                change={(value) => api.setField("fallbackValue", value)}
              />
            </>
          )}
          <Box as="label" fontSize="sm">
            Priority
            <Input
              mt="1"
              value={api.priorityInput}
              disabled={api.submitting}
              onChange={(event) => api.setPriorityInput(event.target.value)}
              onBlur={api.blurPriority}
            />
          </Box>
        </>
      )}
      {api.hidePerValue &&
        api.siblings.map((item, index) => (
          <Stack key={item.id} p="3" bg="#0d1928" rounded="md">
            <Text>{item.valueName || item.on || item.name}</Text>
            <Toggle
              label="Set as fallback value"
              checked={item.fallbackValue}
              change={(value) => api.setFallback(item.id, value)}
            />
            <HStack wrap="wrap">
              <Button
                size="xs"
                onClick={() => {
                  if (api.canEditValue(item.id)) setChild(item.id)
                }}
              >
                Edit
              </Button>
              <Button
                size="xs"
                disabled={!index}
                onClick={() => api.moveValue(item.id, -1)}
              >
                Move up
              </Button>
              <Button
                size="xs"
                disabled={index === api.siblings.length - 1}
                onClick={() => api.moveValue(item.id, 1)}
              >
                Move down
              </Button>
              <Button size="xs" onClick={() => api.duplicateValue(item.id)}>
                Duplicate
              </Button>
              <Button
                size="xs"
                colorPalette="red"
                onClick={() => api.requestDeleteValue(item.id)}
              >
                Delete
              </Button>
            </HStack>
          </Stack>
        ))}
      {api.canDelete && (
        <Button colorPalette="red" variant="plain" onClick={api.requestDelete}>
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
          <Confirmation api={api} title="Remove launch option" action="Confirm">
            {prompt.type === "delete" && prompt.deleteGroup
              ? "Remove all " + prompt.ids.length + " values?"
              : "Remove " + (prompt.name || "Unnamed") + "?"}
          </Confirmation>
        ))}
    </Modal>
  )
}
