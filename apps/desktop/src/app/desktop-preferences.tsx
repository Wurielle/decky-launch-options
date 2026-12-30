import { Button, Stack, Switch, Text } from "@chakra-ui/react"
import { invoke, isTauri } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { useEffect, useRef, useState } from "react"
import { ErrorBanner, StateMessage } from "./state-message"

const options = [
  ["showTrayIcon", "Show tray icon"],
  ["closeToTray", "Close to tray"],
  ["startAtLogin", "Start at login"],
] as const

type Preference = (typeof options)[number][0]
type Preferences = Record<Preference, boolean> & {
  trayAvailable: boolean
  loginAvailable: boolean
  trayError: string | null
  loginError: string | null
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

// Keep in-flight changes alive when Settings closes, even without a library.
export function useDesktopPreferences() {
  const [values, setValues] = useState<Preferences>()
  const [loadError, setLoadError] = useState<string>()
  const [failure, setFailure] = useState<{ key: Preference; text: string }>()
  const [saving, setSaving] = useState(false)
  const pending = useRef<Promise<Preferences>>()
  const revision = useRef(0)

  function update(snapshot: Preferences) {
    revision.current++
    setValues(snapshot)
    setLoadError(undefined)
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
      if (id === revision.current) update(current)
    } catch (error) {
      if (id === revision.current) setLoadError(message(error))
    }
  }

  async function save(key: Preference, value: boolean) {
    if (pending.current) return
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

  return {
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
  const tray = useRef<HTMLInputElement>(null)
  const retrying = useRef(false)
  useEffect(() => {
    if (retrying.current && !loadError && values) {
      tray.current?.focus()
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
        const disabled =
          key === "closeToTray"
            ? !values.showTrayIcon || !values.trayAvailable
            : key === "startAtLogin" && !values.loginAvailable
        const hint =
          key === "showTrayIcon"
            ? values.trayError
            : key === "startAtLogin"
              ? values.loginError
              : null
        const error = failure?.key === key ? failure.text : undefined
        return (
          <Stack key={key} gap="1">
            <Switch.Root
              justifyContent="space-between"
              checked={values[key]}
              disabled={disabled}
              readOnly={saving}
              onCheckedChange={({ checked }) => void desktop.save(key, checked)}
            >
              {/* Let the host response update the hidden checkbox as well as
                  the thumb. A rejected write leaves both at their old value. */}
              <Switch.HiddenInput
                ref={key === "showTrayIcon" ? tray : undefined}
                onClick={(event) => event.preventDefault()}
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
          </Stack>
        )
      })}
    </>
  )
}
