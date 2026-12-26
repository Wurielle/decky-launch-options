import {
  Alert,
  Badge,
  Box,
  Button,
  Center,
  Dialog,
  Flex,
  Grid,
  Heading,
  HStack,
  Image,
  Portal,
  Spinner,
  Stack,
  Text,
} from "@chakra-ui/react"
import {
  Gamepad2,
  HardDrive,
  LockKeyhole,
  Radio,
  RefreshCw,
  UserRound,
} from "lucide-react"
import { useEffect } from "react"
import { Editor } from "./editor"
import { GameList } from "./game-list"
import type { LibrarySnapshot } from "./steam"
import { useLibrary } from "./use-library"
import { useWindowClose } from "./use-window-close"

function Connection({ library }: { library: LibrarySnapshot }) {
  const { canWrite, ipcConnected, ipcStatus } = library
  return (
    <HStack
      as="footer"
      role="status"
      bg="#121c2a"
      borderTopWidth="1px"
      py="2.5"
      px="5"
      gap="3"
      maxH="25vh"
      overflowY="auto"
    >
      <Badge
        colorPalette={!canWrite ? "orange" : ipcConnected ? "teal" : "blue"}
        size="md"
        flexShrink="0"
      >
        {!canWrite ? (
          <>
            <LockKeyhole /> Read-only
          </>
        ) : ipcConnected ? (
          <>
            <Radio /> Live
          </>
        ) : (
          <>
            <HardDrive /> Offline
          </>
        )}
      </Badge>
      <Text fontSize="sm" color="gray.300" overflowWrap="anywhere">
        {ipcStatus}
      </Text>
    </HStack>
  )
}

export default function App() {
  const state = useLibrary()
  const closeError = useWindowClose(state)
  const {
    library,
    game,
    operation,
    libraryError,
    pendingDiscard,
    cancelDiscard,
  } = state

  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.isComposing
      )
        return
      const key = event.key.toLowerCase()
      if (key === "s") {
        event.preventDefault()
        if (!event.repeat) void state.save()
      }
      if (key === "f" && !pendingDiscard) {
        event.preventDefault()
        document.getElementById("game-search")?.focus()
      }
    }
    window.addEventListener("keydown", shortcuts)
    return () => window.removeEventListener("keydown", shortcuts)
  }, [state, pendingDiscard])

  return (
    <Flex
      direction="column"
      h="100vh"
      bg="#0f1723"
      color="gray.100"
      colorPalette="cyan"
    >
      <HStack
        as="header"
        bg="#151f2f"
        gap="3"
        px="5"
        py="3.5"
        borderBottomWidth="1px"
        wrap="wrap"
      >
        <Image src="/icon.svg" boxSize="9" alt="" />
        <Heading as="h1" size="lg" letterSpacing="tight" mr="auto">
          Launch Options
        </Heading>
        {library && library.activeUser > 0 && (
          <HStack color="gray.300" fontSize="sm" mr="2">
            <UserRound size={16} /> Account {library.activeUser}
          </HStack>
        )}
        <Button
          colorPalette="gray"
          variant="outline"
          size="sm"
          disabled={state.locked}
          loading={operation === "refresh"}
          loadingText="Scanning"
          onClick={state.refresh}
        >
          <RefreshCw /> Refresh library
        </Button>
      </HStack>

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

      {library ? (
        <Grid
          flex="1"
          minH="0"
          templateColumns="clamp(16rem, 31vw, 24rem) minmax(0, 1fr)"
        >
          <GameList
            games={library.games}
            selectedId={game?.appId}
            disabled={state.locked || !!libraryError}
            select={state.select}
          />
          <Box as="main" minH="0" overflowY="auto" p={{ base: "5", lg: "8" }}>
            {game ? (
              <Editor state={state} />
            ) : (
              <Center h="full">
                <Stack textAlign="center" align="center" color="gray.400">
                  <Gamepad2 size={40} />
                  <Heading color="gray.100">
                    {library.games.length
                      ? "Select a game"
                      : "No installed games found"}
                  </Heading>
                  <Text fontSize="sm">
                    {library.games.length
                      ? "Enable redistributables to see more entries."
                      : "Refresh the library after installing a game in Steam."}
                  </Text>
                </Stack>
              </Center>
            )}
          </Box>
        </Grid>
      ) : (
        <Center flex="1">
          {libraryError ? (
            <Button onClick={state.refresh}>
              <RefreshCw /> Try again
            </Button>
          ) : (
            <HStack role="status">
              <Spinner color="cyan.300" />
              Scanning Steam libraries…
            </HStack>
          )}
        </Center>
      )}
      {library && !libraryError && <Connection library={library} />}

      <Dialog.Root
        open={Boolean(pendingDiscard)}
        onOpenChange={({ open }) => {
          if (!open) cancelDiscard()
        }}
        role="alertdialog"
        placement="center"
        size="sm"
        lazyMount
        unmountOnExit
      >
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content bg="#182437">
              <Dialog.Header>
                <Dialog.Title>Discard unsaved changes?</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Dialog.Description color="gray.300" overflowWrap="anywhere">
                  Your changes to {game?.name} will be lost.
                </Dialog.Description>
              </Dialog.Body>
              <Dialog.Footer>
                <Button variant="outline" onClick={cancelDiscard}>
                  Keep editing
                </Button>
                <Button
                  colorPalette="red"
                  onClick={() => {
                    cancelDiscard()
                    pendingDiscard?.action()
                  }}
                >
                  {pendingDiscard?.exit
                    ? "Discard and exit"
                    : "Discard changes"}
                </Button>
              </Dialog.Footer>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
    </Flex>
  )
}
