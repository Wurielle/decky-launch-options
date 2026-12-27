import { Alert, Flex } from "@chakra-ui/react"
import { useEffect } from "react"
import { AppsPage } from "./apps-page"
import { useLibrary } from "./use-library"
import { useWindowClose } from "./use-window-close"

export default function App() {
  const state = useLibrary()
  const closeError = useWindowClose(state)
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
    <Flex
      direction="column"
      h="100vh"
      bg="#0f1723"
      color="gray.100"
      colorPalette="cyan"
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
            Could not refresh the Steam library. {libraryError}
          </Alert.Description>
        </Alert.Root>
      )}

      <AppsPage state={state} />
    </Flex>
  )
}
