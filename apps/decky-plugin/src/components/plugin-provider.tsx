import { toaster } from "@decky/api"
import {
  ConfirmModal,
  DialogBody,
  DialogHeader,
  DialogFooter,
  DialogButton,
  ModalRoot,
  showModal,
} from "@decky/ui"
import { useStore } from "@tanstack/react-store"
import {
  createContext,
  PropsWithChildren,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react"
import type {
  Notification,
  PlatformAdapter,
  StoreAdapter,
} from "launch-options-core/adapters"
import type { connectConfirmation } from "launch-options-core/machines/confirmation"
import type { PluginServices } from "../stores"

const PluginContext = createContext<{
  platform: PlatformAdapter &
    Pick<
      PluginServices["platform"],
      "observeInfo" | "pickLogFile" | "readLogFile"
    >
  store: StoreAdapter
  settings: PluginServices["settings"]
  preferences: PluginServices["preferences"]
  sync: PluginServices["sync"]
  services: PluginServices
  loading: boolean
  onNotify: (notification: Notification) => void
} | null>(null)

export function usePlugin() {
  const plugin = useContext(PluginContext)
  if (!plugin) throw new Error("Missing PluginProvider")
  return plugin
}

export function PluginProvider({
  children,
  services,
}: PropsWithChildren<{ services: PluginServices }>) {
  const { settings: settingsService, lifecycle } = services
  const { isActive } = settingsService
  const onNotify = useMemo(
    () =>
      ({ title, body, tone }: Notification) => {
        if (lifecycle.active && isActive())
          toaster.toast({
            title,
            body,
            duration: 5000,
            critical: tone === "error",
          })
      },
    [lifecycle, isActive],
  )
  const readOnly = useStore(settingsService.readOnly)
  const loading = useStore(
    settingsService.store,
    () => !settingsService.persisted(),
  )
  const value = useMemo(
    () => ({ ...services, services, onNotify, loading }),
    [services, onNotify, loading],
  )
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (failed || !lifecycle.active || !isActive()) return
    // Refresh on each new root, including after an out-of-band restore.
    // Retry here so startup and API calls still fail promptly without a UI.
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    function load(attempt: number) {
      if (!active || !lifecycle.active || !isActive()) return
      void settingsService.load().catch((error) => {
        if (!active || !lifecycle.active || !isActive()) return
        if (attempt < 3) {
          timer = setTimeout(() => load(attempt + 1), 500 * 2 ** attempt)
          return
        }
        setFailed(true)
        onNotify({
          tone: "error",
          title: "Failed to load settings",
          body: error instanceof Error ? error.message : String(error),
        })
      })
    }
    load(0)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [failed, lifecycle, settingsService, isActive, onNotify])
  if (!lifecycle.active || !isActive()) return null
  return (
    <PluginContext.Provider value={value}>
      {readOnly && (
        <>
          <div role="status">
            Settings are read-only while a previous save is unconfirmed. Values
            may change. Editing resumes automatically after verification.
          </div>
          {!loading && (
            <DialogButton
              onClick={() =>
                lifecycle.active &&
                isActive() &&
                void settingsService.load().catch((error) =>
                  onNotify({
                    tone: "error",
                    title: "Failed to refresh settings",
                    body:
                      error instanceof Error ? error.message : String(error),
                  }),
                )
              }
            >
              Refresh settings
            </DialogButton>
          )}
        </>
      )}
      {failed && loading ? (
        <DialogButton
          onClick={() => {
            if (lifecycle.active && isActive()) setFailed(false)
          }}
        >
          Retry loading settings
        </DialogButton>
      ) : (
        children
      )}
    </PluginContext.Provider>
  )
}

interface ConfirmationDialog {
  title: string
  description: string
  okText?: string
  cancelText?: string
  cancelFirst?: boolean
}

export function useConfirmation(
  api: ReturnType<typeof connectConfirmation>,
  dialog: ConfirmationDialog | null,
  signal?: AbortSignal,
) {
  const requestId = dialog ? api.confirmationId : null
  useEffect(() => {
    if (!dialog || signal?.aborted) return
    // connect captures the ID in these callbacks. Never redirect an old
    // Decky dialog to the callbacks from a later render.
    const { confirm, cancel } = api
    let active = true
    const finish = (action: () => void, close: boolean) => {
      if (!active) return
      active = false
      signal?.removeEventListener("abort", dismiss)
      if (close) modal.Close()
      action()
    }
    const dismiss = () => {
      if (!active) return
      active = false
      signal?.removeEventListener("abort", dismiss)
      modal.Close()
    }
    const onCancel = () => finish(cancel, true)
    const onOK = () => finish(confirm, true)
    const cancelText = dialog.cancelText ?? "Cancel"
    const okText = dialog.okText ?? "Confirm"
    // ConfirmModal has no initial focus prop. For destructive resets put
    // Cancel first in the controller order and focus it on mount.
    const modal = showModal(
      dialog.cancelFirst ? (
        <ModalRoot onCancel={onCancel} onEscKeypress={onCancel}>
          <DialogHeader>{dialog.title}</DialogHeader>
          <DialogBody>{dialog.description}</DialogBody>
          <DialogFooter style={{ display: "flex", gap: 12 }}>
            <DialogButton ref={(button) => button?.focus()} onClick={onCancel}>
              {cancelText}
            </DialogButton>
            <DialogButton onClick={onOK}>{okText}</DialogButton>
          </DialogFooter>
        </ModalRoot>
      ) : (
        <ConfirmModal
          strTitle={dialog.title}
          strDescription={dialog.description}
          strOKButtonText={okText}
          strCancelButtonText={cancelText}
          onOK={onOK}
          onCancel={onCancel}
        />
      ),
      undefined,
      { strTitle: dialog.title, fnOnClose: () => finish(cancel, false) },
    )
    signal?.addEventListener("abort", dismiss, { once: true })
    return dismiss
  }, [requestId, signal])
}
