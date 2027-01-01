import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createContext, useEffect, useState, type ReactNode } from "react"
import { fetchNoCors } from "../store-platform"
import { createRecipeStores } from "./catalog"
import { createPresetPersistence } from "./persistence"

export const recipeStores = createRecipeStores(fetchNoCors, () => localStorage)
export const Persistence = createContext<ReturnType<
  typeof createPresetPersistence
> | null>(null)

export function StoreProvider({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient())
  const [cache] = useState(() => createPresetPersistence(client))
  useEffect(() => {
    void cache.start()
    return cache.stop
  }, [cache])
  return (
    <QueryClientProvider client={client}>
      <Persistence.Provider value={cache}>{children}</Persistence.Provider>
    </QueryClientProvider>
  )
}
