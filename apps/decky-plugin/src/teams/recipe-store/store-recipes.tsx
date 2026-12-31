import { fetchNoCors } from "@decky/api"
import {
  ButtonItem,
  DialogButton,
  Field,
  Focusable,
  PanelSectionRow,
  TextField,
} from "@decky/ui"
import { usePlugin } from "../../components/plugin-provider"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { StateMessage } from "../../components/state-message"
import { TabLoading } from "../../components/tab-loading"
import { FaSyncAlt } from "react-icons/fa"
import { importRecipeEventType } from "launch-options-core/shared"
import {
  LaunchOptionControl,
  LaunchOptionControls,
  LaunchOptionFocusList,
} from "../../components/launch-option-focus"
import { browseRecipes, recipeForReview } from "./catalog"
import type { GithubStore } from "./store"

export function StoreRecipes({
  store,
  storeUrl,
}: {
  store: GithubStore
  storeUrl?: string
}) {
  const { settings } = usePlugin()
  const [search, setSearch] = useState("")
  const recipes = useQuery(
    browseRecipes(store, fetchNoCors, search),
    settings.queryClient,
  )
  const filteredRecipes = recipes.data
  const loading = recipes.isPending || recipes.isFetching

  return (
    <LaunchOptionFocusList
      style={{
        display: "flex",
        flexDirection: "column",
        gap: loading ? 0 : 6,
        minHeight: "100%",
      }}
    >
      <Field childrenLayout="inline" childrenContainerWidth="max">
        <LaunchOptionControls style={{ width: "100%" }}>
          <LaunchOptionControl control="value" style={{ flex: 1, minWidth: 0 }}>
            <TextField
              aria-label="Search recipes"
              {...{ placeholder: "Search recipes…" }}
              style={{ width: "100%" }}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </LaunchOptionControl>
          <LaunchOptionControl control="actions">
            <DialogButton
              aria-label="Refetch recipes"
              style={{
                minWidth: 40,
                width: 40,
                height: 40,
                padding: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
              disabled={recipes.isFetching}
              onClick={() => void recipes.refetch()}
            >
              <FaSyncAlt />
            </DialogButton>
          </LaunchOptionControl>
        </LaunchOptionControls>
      </Field>
      {loading ? (
        <TabLoading label="Loading recipes" />
      ) : recipes.error ? (
        <StateMessage role="alert">{recipes.error.message}</StateMessage>
      ) : !filteredRecipes?.length ? (
        <StateMessage>
          {search.trim() ? "No matching recipes." : "No recipes found."}
        </StateMessage>
      ) : (
        <Focusable
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
            gap: 6,
          }}
        >
          {filteredRecipes.map((recipe, index) => (
            <div key={`${recipe.name}-${index}`} style={{ minWidth: 0 }}>
              <PanelSectionRow>
                <ButtonItem
                  layout="below"
                  onClick={() => {
                    const detail = recipeForReview(recipe, store, storeUrl)
                    if (!detail) return
                    window.dispatchEvent(
                      new CustomEvent(importRecipeEventType, { detail }),
                    )
                  }}
                >
                  {recipe.name}
                </ButtonItem>
              </PanelSectionRow>
            </div>
          ))}
        </Focusable>
      )}
    </LaunchOptionFocusList>
  )
}
