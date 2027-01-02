import { Button, Flex, Stack, Switch, Text } from "@chakra-ui/react"
import { invoke, isTauri } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { useEffect, useRef, useState } from "react"
import { ErrorBanner, StateMessage } from "./state-message"

const options = [
  ["startMinimized", "Start minimized"],
  ["closeToTray", "Close to tray"],
  ["startAtLogin", "Start at login"],
  ["automaticUpdates", "Check for updates automatically"],
] as const

type Preference = (typeof options)[number][0]
type Preferences = Record<Exclude<Preference, "automaticUpdates">, boolean> & {
  generation?: number
  updates?: {
    automatic: boolean
    checking?: boolean
    version?: string
    error?: string
  }
  trayAvailable: boolean
  loginAvailable: boolean
  trayError: string | null
  loginError: string | null
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

// Keep in-flight changes alive when Settings closes, even without a library.
export function useDesktopPreferences(
  flushEdits: () => Promise<unknown> | undefined,
) {
  const [values, setValues] = useState<Preferences>()
  const [loadError, setLoadError] = useState<string>()
  const [failure, setFailure] = useState<{ key: Preference; text: string }>()
  const [saving, setSaving] = useState(false)
  const pending = useRef<Promise<Preferences>>()
  const revision = useRef(0)
  const generation = useRef(0)
  const windowAction = useRef<"close" | "install">()
  const [installing, setInstalling] = useState(false)
  const [checking, setChecking] = useState(false)
  const [checked, setChecked] = useState(false)
  const [updateError, setUpdateError] = useState<string>()

  function update(snapshot: Preferences) {
    // Native replies and events can arrive out of lock order. The browser
    // preview has no events and does not issue generations.
    if ((snapshot.generation ?? 0) < generation.current) return false
    generation.current = snapshot.generation ?? 0
    revision.current++
    if (snapshot.updates?.checking) {
      setChecked(false)
      setUpdateError(undefined)
    }
    setValues(snapshot)
    setLoadError(undefined)
    return true
  }

  useEffect(() => {
    if (!isTauri()) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void listen<Preferences>("desktop-preferences-changed", (event) => {
      if (!disposed) update(event.payload)
    })
      .then((stop) => {
        if (disposed) stop()
        else unlisten = stop
      })
      .catch((error) => {
        if (!disposed) setLoadError(message(error))
      })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  async function load() {
    const id = ++revision.current
    setLoadError(undefined)
    try {
      const current = await invoke<Preferences>("get_desktop_preferences")
      if (current.generation !== undefined || id === revision.current)
        update(current)
    } catch (error) {
      if (id === revision.current) setLoadError(message(error))
    }
  }

  async function save(key: Preference, value: boolean) {
    if (pending.current || windowAction.current) return
    revision.current++
    setSaving(true)
    setFailure(undefined)
    try {
      pending.current = invoke<Preferences>("set_desktop_preference", {
        key,
        value,
      })
      update(await pending.current)
    } catch (error) {
      setFailure({ key, text: message(error) })
      // A failed OS change may also reflect a change outside this window.
      await load()
    } finally {
      pending.current = undefined
      setSaving(false)
    }
  }

  async function check() {
    if (
      checking ||
      pending.current ||
      windowAction.current ||
      values?.updates?.checking
    )
      return
    setChecking(true)
    setUpdateError(undefined)
    try {
      const current = await invoke<Preferences>("check_for_update")
      if (update(current)) setChecked(!current.updates?.checking)
    } catch (error) {
      setUpdateError(message(error))
    } finally {
      setChecking(false)
    }
  }

  async function install(version: string) {
    if (
      windowAction.current ||
      pending.current ||
      checking ||
      values?.updates?.checking
    )
      return
    windowAction.current = "install"
    setInstalling(true)
    setUpdateError(undefined)
    try {
      try {
        await flushEdits()
      } catch (error) {
        throw new Error("Could not finish saving. " + message(error))
      }
      await invoke("install_update", { version })
    } catch (error) {
      setUpdateError(message(error))
      windowAction.current = undefined
      setInstalling(false)
    }
  }

  return {
    windowAction,
    installing,
    check,
    install,
    checked,
    checking: checking || values?.updates?.checking,
    updateError: updateError ?? values?.updates?.error,
    values,
    load,
    loadError,
    save,
    saving,
    failure,
    flush: () => pending.current,
  }
}

export type DesktopPreferences = ReturnType<typeof useDesktopPreferences>

export function DesktopSwitches({ desktop }: { desktop: DesktopPreferences }) {
  const { values, failure, loadError, saving } = desktop
  const startMinimized = useRef<HTMLInputElement>(null)
  const retrying = useRef(false)
  useEffect(() => {
    if (retrying.current && !loadError && values) {
      startMinimized.current?.focus()
      retrying.current = false
    }
  }, [loadError, values])
  if (loadError)
    return (
      <ErrorBanner message={loadError}>
        <Button
          size="sm"
          onClick={() => {
            retrying.current = true
            void desktop.load()
          }}
        >
          Reload
        </Button>
      </ErrorBanner>
    )
  if (!values) return <StateMessage role="status">Loading...</StateMessage>
  return (
    <>
      {options.map(([key, label]) => {
        if (key === "automaticUpdates" && !values.updates) return null
        const disabled =
          key === "closeToTray"
            ? !values.trayAvailable
            : key === "startAtLogin" && !values.loginAvailable
        const hint =
          key === "startMinimized"
            ? values.trayError
            : key === "startAtLogin"
              ? values.loginError
              : null
        const error = failure?.key === key ? failure.text : undefined
        const checked =
          key === "automaticUpdates" ? !!values.updates?.automatic : values[key]
        return (
          <Stack key={key} gap="1">
            <Switch.Root
              justifyContent="space-between"
              checked={checked}
              disabled={disabled}
              readOnly={saving}
              onCheckedChange={({ checked }) => void desktop.save(key, checked)}
            >
              {/* Keep the checkbox at the confirmed value until the host
                  responds. Cancelling the click can undo a fast response. */}
              <Switch.HiddenInput
                ref={key === "startMinimized" ? startMinimized : undefined}
                onChange={(event) => {
                  event.currentTarget.checked = checked
                }}
                aria-disabled={disabled || saving || undefined}
                aria-describedby={error || hint ? key + "-message" : undefined}
              />
              <Switch.Label>{label}</Switch.Label>
              <Switch.Control opacity={saving && !disabled ? 0.5 : undefined}>
                <Switch.Thumb />
              </Switch.Control>
            </Switch.Root>
            {(error || hint) && (
              <Text
                id={key + "-message"}
                fontSize="sm"
                overflowWrap="anywhere"
                role={error ? "alert" : undefined}
                color={error ? "fg.error" : "fg.muted"}
              >
                {error ?? hint}
              </Text>
            )}
            {key === "startAtLogin" && !isTauri() && (
              <Text fontSize="sm" color="fg.muted">
                Tray and login settings are simulated in this preview.
              </Text>
            )}
            {key === "automaticUpdates" && values.updates && (
              <UpdateActions
                desktop={desktop}
                version={values.updates.version}
              />
            )}
          </Stack>
        )
      })}
    </>
  )
}

function UpdateActions({
  desktop,
  version,
}: {
  desktop: DesktopPreferences
  version?: string
}) {
  const { checking, installing, checked, saving, updateError } = desktop
  const status = installing
    ? "Installing update…"
    : checking
      ? "Checking for updates…"
      : (updateError ??
        (version
          ? `Launch Options ${version} is available.`
          : checked
            ? "Launch Options is up to date."
            : null))
  const failed = !!updateError && !checking && !installing
  return (
    <Flex align="center" justify="end" wrap="wrap" gap="2">
      {status && (
        <Text
          flex="1 1 160px"
          role={failed ? "alert" : "status"}
          fontSize="sm"
          color={failed ? "fg.error" : "fg.muted"}
          overflowWrap="anywhere"
        >
          {status}
        </Text>
      )}
      <Button
        variant="outline"
        disabled={!!checking || installing || saving}
        onClick={() => void desktop.check()}
      >
        Check for updates
      </Button>
      {version && (
        <Button
          disabled={!!checking || installing || saving}
          onClick={() => void desktop.install(version)}
        >
          Install and restart
        </Button>
      )}
    </Flex>
  )
}
