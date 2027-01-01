import { usePlugin } from "../../../components/plugin-provider"
import { recipeStores } from "../../../adapters/decky/recipe-store"
import {
  ButtonItem,
  Focusable,
  PanelSectionRow,
  showModal,
  Tabs,
} from "@decky/ui"
import { useEffect, useState } from "react"
import { StateMessage } from "../../../components/state-message"
import { ModalWrapper } from "../../launch-options/components/modal-wrapper"
import { AddStoreForm } from "../add-store-form"
import type { SavedStore } from "../store"
import { hasDefaultStore, storeTab } from "../catalog"
import { StoreRecipes } from "../store-recipes"
import { StoreList } from "../store-list"

export function RecipeStorePage({ initialTab }: { initialTab?: "stores" }) {
  const { onNotify, services } = usePlugin()
  const [tab, setTab] = useState<string | undefined>(initialTab)
  const [readyToShow, setReadyToShow] = useState(true)
  const [stores, setStores] = useState<SavedStore[]>([])
  const [storeError, setStoreError] = useState("")
  const [manager] = useState(() =>
    recipeStores.manage(setStores, setStoreError, onNotify),
  )
  const activeTab = storeTab(stores, tab)
  useEffect(() => {
    setTab(initialTab)
    manager.refresh()
    return manager.dispose
  }, [manager, initialTab])

  // Match the per-app page's focus reset when switching Steam tabs.
  useEffect(() => {
    setReadyToShow(false)
    const timeout = window.setTimeout(() => setReadyToShow(true), 100)
    return () => window.clearTimeout(timeout)
  }, [activeTab])

  return (
    <div
      style={{
        marginTop: 40,
        height: "calc(100% - 40px - 42px)",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div style={{ flex: 1, minHeight: 0 }}>
        <Tabs
          activeTab={activeTab}
          onShowTab={setTab}
          autoFocusContents
          tabs={[
            {
              id: "stores",
              title: "Stores",
              content: readyToShow && (
                <Focusable
                  key="stores"
                  style={{
                    height: "100%",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <PanelSectionRow>
                    <ButtonItem
                      layout="below"
                      onClick={() => {
                        const modal = showModal(
                          <ModalWrapper
                            services={services}
                            title="Add recipe store"
                            onClose={() => modal.Close()}
                          >
                            <AddStoreForm
                              hasDefaultStore={hasDefaultStore(stores)}
                              onAdded={() => {
                                manager.refresh()
                                modal.Close()
                              }}
                            />
                          </ModalWrapper>,
                        )
                      }}
                    >
                      Add recipe store
                    </ButtonItem>
                  </PanelSectionRow>
                  {storeError && (
                    <StateMessage role="alert">{storeError}</StateMessage>
                  )}
                  <StoreList
                    stores={stores}
                    onMove={manager.move}
                    onUpdate={manager.update}
                    onDelete={manager.remove}
                  />
                </Focusable>
              ),
            },
            ...stores.map(({ url, store }) => ({
              id: `store:${url}`,
              title: stores.some(
                (other) => other.url !== url && other.store.name === store.name,
              )
                ? `${store.name} (${store.github.branch})`
                : store.name,
              content: readyToShow && (
                <Focusable key={url} style={{ height: "100%" }}>
                  <StoreRecipes store={store} storeUrl={url} />
                </Focusable>
              ),
            })),
          ]}
        />
      </div>
    </div>
  )
}
