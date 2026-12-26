import { toaster } from "@decky/api"
import { ConfirmModal, DialogButton, showModal } from "@decky/ui"
import { useStore } from "@tanstack/react-store"
import {
  createContext,
  PropsWithChildren,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react"
import { platformAdapter, storeAdapter } from "../adapters/decky"
import type {
  Notification,
  PlatformAdapter,
  StoreAdapter,
} from "launch-options-core/adapters"
import type { connectConfirmation } from "launch-options-core/machines/confirmation"
import {
  launchOptionsSyncService,
  preferencesStore,
  settingsService,
} from "../stores"

interface PluginServices {
  settings: typeof settingsService
  preferences: typeof preferencesStore
  sync: typeof launchOptionsSyncService
  store: StoreAdapter
  platform: PlatformAdapter &
    Pick<typeof platformAdapter, "observeInfo" | "pickLogFile" | "readLogFile">
  onNotify: (notification: Notification) => void
}

const services: PluginServices = {
  settings: settingsService,
  preferences: preferencesStore,
  sync: launchOptionsSyncService,
  store: storeAdapter,
  platform: platformAdapter,
  onNotify({ title, body, tone }) {
    toaster.toast({ title, body, duration: 5000, critical: tone === "error" })
  },
}

const PluginContext = createContext<
  (PluginServices & { loading: boolean }) | null
>(null)

export function usePlugin() {
  const plugin = useContext(PluginContext)
  if (!plugin) throw new Error("Missing PluginProvider")
  return plugin
}

export function PluginProvider({ children }: PropsWithChildren) {
  const readOnly = useStore(settingsService.readOnly)
  const loading = useStore(
    settingsService.store,
    () => !settingsService.persisted(),
  )
  const value = useMemo(() => ({ ...services, loading }), [loading])
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (failed) return
    // Refresh on each new root, including after an out-of-band restore.
    // Retry here so startup and API calls still fail promptly without a UI.
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    function load(attempt: number) {
      void settingsService.load().catch((error) => {
        if (!active) return
        if (attempt < 3) {
          timer = setTimeout(() => load(attempt + 1), 500 * 2 ** attempt)
          return
        }
        setFailed(true)
        services.onNotify({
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
  }, [failed])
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
                void settingsService.load().catch((error) =>
                  services.onNotify({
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
        <DialogButton onClick={() => setFailed(false)}>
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
    const modal = showModal(
      <ConfirmModal
        strTitle={dialog.title}
        strDescription={dialog.description}
        strOKButtonText={dialog.okText ?? "Confirm"}
        strCancelButtonText={dialog.cancelText ?? "Cancel"}
        onOK={() => finish(confirm, true)}
        onCancel={() => finish(cancel, true)}
      />,
      undefined,
      { strTitle: dialog.title, fnOnClose: () => finish(cancel, false) },
    )
    signal?.addEventListener("abort", dismiss, { once: true })
    return dismiss
  }, [requestId, signal])
}
