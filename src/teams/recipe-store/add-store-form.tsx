import { usePlugin } from "../../components/plugin-provider"
import { recipeStores } from "../../adapters/decky/recipe-store"
import { createStoreForm, type StoreFormOperation } from "./catalog"
import { DialogButton, Field, Focusable, TextField } from "@decky/ui"
import { useEffect, useRef, useState } from "react"
import { StateMessage } from "../../components/state-message"
import { defaultRecipeStore } from "./store"
import { readClipboardText } from "../../utils/clipboard"

export function AddStoreForm({
  onAdded,
  hasDefaultStore,
}: {
  onAdded: () => void
  hasDefaultStore: boolean
}) {
  const { onNotify } = usePlugin()
  const [url, setUrl] = useState("")
  const [operation, setOperation] = useState<StoreFormOperation | null>(null)
  const [error, setError] = useState("")
  const formRef = useRef<HTMLDivElement>(null)
  const [form] = useState(() =>
    createStoreForm({
      add: (target, signal) => recipeStores.add(target, signal, onNotify),
      onAdded,
      onUrl: setUrl,
      onError: setError,
      onBusy: setOperation,
    }),
  )
  useEffect(form.attach, [form])
  const paste = () => {
    const element = formRef.current
    if (element) void form.paste(() => readClipboardText(element))
  }

  return (
    <div
      ref={formRef}
      style={{ display: "flex", flexDirection: "column", gap: 22 }}
    >
      <Focusable style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <Focusable>
          <Field label="Store URL" childrenLayout="below">
            <TextField
              aria-label="Store URL"
              style={{ width: "100%" }}
              value={url}
              disabled={!!operation}
              onChange={(event) => setUrl(event.target.value)}
            />
          </Field>
        </Focusable>
        <DialogButton disabled={!!operation} onClick={paste}>
          {operation === "paste"
            ? "Reading clipboard…"
            : "Paste from clipboard"}
        </DialogButton>
        {!hasDefaultStore && (
          <DialogButton
            disabled={!!operation}
            onClick={() => form.add(defaultRecipeStore.url)}
          >
            Add default store
          </DialogButton>
        )}
      </Focusable>
      {error && <StateMessage role="alert">{error}</StateMessage>}
      <DialogButton
        style={{ flex: 1 }}
        disabled={!!operation || !url.trim()}
        onClick={() => form.add(url)}
      >
        {operation === "add" ? "Adding store…" : "Add store"}
      </DialogButton>
    </div>
  )
}
