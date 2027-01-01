import { Alert, Flex } from "@chakra-ui/react"
import { useEffect } from "react"
import { StoreProvider } from "./store/provider"
import { AppsPage } from "./apps-page"
import { useLibrary } from "./use-library"
import { useDesktopPreferences } from "./desktop-preferences"
import { useWindowClose } from "./use-window-close"

export default function App() {
  const state = useLibrary()
  const desktop = useDesktopPreferences(state.flush)
  const closeError = useWindowClose(state, desktop)
  const { libraryError } = state

  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.isComposing
      )
        return
      if (document.querySelector('[role="dialog"][data-state="open"]')) return
      const key = event.key.toLowerCase()
      if (key === "f") {
        event.preventDefault()
        const search = document.getElementById("game-search")
        search?.focus()
        // The toolbar may have scrolled away while the input kept focus.
        search?.scrollIntoView?.({ block: "start" })
      }
    }
    window.addEventListener("keydown", shortcuts)
    return () => window.removeEventListener("keydown", shortcuts)
  }, [])

  return (
    <Flex direction="column" h="100vh" bg="bg" color="fg">
      {closeError && (
        <Alert.Root status="error" role="alert" rounded="none">
          <Alert.Indicator />
          <Alert.Description>{closeError}</Alert.Description>
        </Alert.Root>
      )}
      {libraryError && (
        <Alert.Root
          status="error"
          role="alert"
          rounded="none"
          px="5"
          overflowWrap="anywhere"
        >
          <Alert.Indicator />
          <Alert.Description>
            Could not refresh the library. {libraryError}
          </Alert.Description>
        </Alert.Root>
      )}

      <StoreProvider>
        <AppsPage state={state} desktop={desktop} />
      </StoreProvider>
      {state.toast}
    </Flex>
  )
}
