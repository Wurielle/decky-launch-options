import { Alert, Box, Flex } from "@chakra-ui/react"
import { useEffect } from "react"
import { StoreProvider } from "./store/provider"
import { AppsPage } from "./apps-page"
import { useLibrary } from "./use-library"
import { useDesktopPreferences } from "./desktop-preferences"
import { useWindowClose } from "./use-window-close"
import { usePageInset } from "./page-header"

export default function App() {
  const state = useLibrary()
  const desktop = useDesktopPreferences(state.flush)
  const closeError = useWindowClose(state, desktop)
  const { libraryError } = state
  const alerts = usePageInset("--alerts-height")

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
        document.getElementById("game-search")?.focus({ preventScroll: true })
      }
    }
    window.addEventListener("keydown", shortcuts)
    return () => window.removeEventListener("keydown", shortcuts)
  }, [])

  return (
    <Flex
      direction="column"
      minH="calc(100vh - var(--preview-height, 0px))"
      bg="bg"
      color="fg"
    >
      <Box
        ref={alerts}
        position="sticky"
        top="var(--preview-height, 0px)"
        zIndex="3"
        maxH="30vh"
        overflowY="auto"
      >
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
      </Box>
      <StoreProvider>
        <AppsPage state={state} desktop={desktop} />
      </StoreProvider>
      {state.toast}
    </Flex>
  )
}
