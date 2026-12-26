import { fetchNoCors } from "@decky/api"
import { createRecipeStores } from "../../teams/recipe-store/catalog"

// Resolve storage lazily so restricted browser storage reaches the error UI.
export const recipeStores = createRecipeStores(fetchNoCors, () => localStorage)
