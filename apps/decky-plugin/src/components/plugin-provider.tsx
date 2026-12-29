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
  platform: PlatformAdapter & Pick<typeof platformAdapter, "observeInfo">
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
  cancelFirst?: boolean
}

export function useConfirmation(
  api: ReturnType<typeof connectConfirmation>,
  dialog: ConfirmationDialog | null,
) {
  const requestId = dialog ? api.confirmationId : null
  useEffect(() => {
    if (!dialog) return
    // connect captures the ID in these callbacks. Never redirect an old
    // Decky dialog to the callbacks from a later render.
    const { confirm, cancel } = api
    let active = true
    const finish = (action: () => void, close: boolean) => {
      if (!active) return
      active = false
      if (close) modal.Close()
      action()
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
    return () => {
      if (!active) return
      active = false
      modal.Close()
    }
  }, [requestId])
}
