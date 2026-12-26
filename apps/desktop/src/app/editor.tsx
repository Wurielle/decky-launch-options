import {
  Alert,
  Box,
  Button,
  Field,
  Flex,
  Heading,
  HStack,
  Kbd,
  Separator,
  Text,
  Textarea,
} from "@chakra-ui/react"
import { Eraser, Folder, HardDrive, Hash, RotateCw, Save } from "lucide-react"
import { useEffect, useRef } from "react"
import type { LibraryState } from "./use-library"

function formatSize(bytes: number) {
  if (!bytes) return "Size unknown"
  const units = ["B", "KiB", "MiB", "GiB", "TiB"]
  const unit = Math.min(Math.floor(Math.log2(bytes) / 10), units.length - 1)
  return `${(bytes / 1024 ** unit).toFixed(unit >= 2 ? 1 : 0)} ${units[unit]}`
}

export function Editor({ state }: { state: LibraryState }) {
  const input = useRef<HTMLTextAreaElement>(null)
  const { game, library, value, operation, editable, dirty, notice } = state
  const feedback = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (notice) feedback.current?.scrollIntoView?.({ block: "nearest" })
  }, [notice])
  if (!game || !library) return null

  return (
    <Box maxW="50rem" mx="auto" overflowWrap="anywhere">
      <Heading
        as="h2"
        size={{ base: "xl", lg: "2xl" }}
        mb="3"
        letterSpacing="tight"
      >
        {game.name}
      </Heading>
      <HStack gap="5" color="gray.300" fontSize="sm" wrap="wrap">
        <HStack>
          <Hash size={15} />
          App ID {game.appId}
        </HStack>
        <HStack>
          <HardDrive size={15} />
          {formatSize(game.sizeOnDisk)}
        </HStack>
      </HStack>
      <HStack mt="1.5" color="gray.400" fontSize="sm">
        <Box flexShrink="0">
          <Folder size={15} />
        </Box>
        <Text>{game.libraryPath}</Text>
      </HStack>
      <Separator my={{ base: "4", lg: "6" }} />
      <Field.Root readOnly={!editable} gap="3">
        <Flex align="center" w="full" justify="space-between">
          <Field.Label fontSize="md" fontWeight="semibold">
            Launch options
          </Field.Label>
          <Button
            size="sm"
            variant="ghost"
            colorPalette="gray"
            color="gray.300"
            loading={operation === "read"}
            loadingText="Reading"
            disabled={
              state.locked || Boolean(state.libraryError) || !library.activeUser
            }
            onClick={state.reload}
          >
            <RotateCw /> Reload
          </Button>
        </Flex>
        <Textarea
          ref={input}
          value={value}
          onChange={(event) => state.edit(event.target.value)}
          readOnly={!editable}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          placeholder={
            !library.activeUser
              ? "No Steam account selected"
              : library.canWrite
                ? "e.g. -novid -windowed -noborder"
                : "No launch options set"
          }
          bg="#090f19"
          borderColor="whiteAlpha.300"
          _placeholder={{ color: "gray.400" }}
          fontFamily="mono"
          color="teal.100"
          fontSize="sm"
          lineHeight="tall"
          rounded="lg"
          p="4"
          resize="vertical"
          h="clamp(4rem, 50vh - 11rem, 18rem)"
        />
        <Field.HelperText color="gray.400" fontSize="sm">
          {!library.canWrite
            ? "Launch options are read-only."
            : !value && dirty
              ? "Saving will remove the launch options for this game."
              : library.ipcConnected
                ? "Changes apply the next time you launch this game."
                : "Keep Steam closed until your changes are saved."}
        </Field.HelperText>
      </Field.Root>
      <Flex gap="3" mt={{ base: "3", lg: "5" }} align="center" wrap="wrap">
        <Text role="status" fontSize="sm" color="orange.200" mr="auto">
          {dirty && "Unsaved changes"}
        </Text>
        <Button
          variant="outline"
          colorPalette="gray"
          disabled={!editable || !value}
          onClick={() => {
            state.edit("")
            input.current?.focus()
          }}
        >
          <Eraser /> Clear
        </Button>
        <Button
          onClick={state.save}
          loading={operation === "save"}
          loadingText="Saving"
          disabled={!editable || !dirty}
          bg="cyan.300"
          color="gray.950"
          _hover={{ bg: "cyan.200" }}
          aria-keyshortcuts="Control+s Meta+s"
        >
          <Save /> Save changes{" "}
          <Kbd hideBelow="lg" bg="blackAlpha.200" color="inherit" aria-hidden>
            Ctrl+S
          </Kbd>
        </Button>
      </Flex>
      {notice && (
        <Alert.Root
          ref={feedback}
          mt="5"
          status={notice.status}
          role={notice.status === "error" ? "alert" : "status"}
        >
          <Alert.Indicator />
          <Alert.Description>{notice.message}</Alert.Description>
        </Alert.Root>
      )}
    </Box>
  )
}
