import {
  Badge,
  Box,
  Flex,
  Input,
  InputGroup,
  Listbox,
  Switch,
  Text,
  createListCollection,
} from "@chakra-ui/react"
import { Library, Search } from "lucide-react"
import { useMemo, useRef, useState } from "react"
import type { InstalledGame } from "./steam"

interface GameListProps {
  games: InstalledGame[]
  selectedId?: number
  disabled: boolean
  select: (appId: number) => void
}

export function GameList({
  games,
  selectedId,
  disabled,
  select,
}: GameListProps) {
  const [query, setQuery] = useState("")
  const [showRedists, setShowRedists] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const collection = useMemo(() => {
    const term = query.trim().toLowerCase()
    return createListCollection({
      items: games.filter(
        (game) =>
          (showRedists || !game.isRedist) &&
          (game.name.toLowerCase().includes(term) ||
            String(game.appId).includes(term)),
      ),
      itemToString: (game) => game.name,
      itemToValue: (game) => String(game.appId),
    })
  }, [games, query, showRedists])

  // Keep the game rows stable while typing in the editor.
  const options = useMemo(
    () =>
      collection.items.map((game) => (
        <Listbox.Item
          key={game.appId}
          item={game}
          title={game.name}
          flex="none"
          px="3"
          py="2.5"
          rounded="md"
          cursor="pointer"
          borderWidth="1px"
          borderColor="transparent"
          _hover={{ bg: "whiteAlpha.100" }}
          _selected={{
            bg: "#153847",
            borderColor: "#287485",
            color: "cyan.100",
          }}
          _highlighted={{ outlineColor: "cyan.300", outlineOffset: "-2px" }}
        >
          <Box minW="0" flex="1">
            <Flex gap="2" align="center">
              <Listbox.ItemText truncate fontWeight="medium">
                {game.name}
              </Listbox.ItemText>
              <Text as="span" color="gray.400" fontSize="xs" fontFamily="mono">
                {game.appId}
              </Text>
            </Flex>
            {game.launchOptions && (
              <Text
                mt="1"
                truncate
                fontFamily="mono"
                fontSize="xs"
                color="teal.200"
              >
                {game.launchOptions}
              </Text>
            )}
          </Box>
        </Listbox.Item>
      )),
    [collection],
  )

  return (
    <Flex
      as="aside"
      bg="#121c2a"
      borderRightWidth="1px"
      direction="column"
      minH="0"
    >
      <Listbox.Root
        variant="plain"
        collection={collection}
        value={selectedId === undefined ? [] : [String(selectedId)]}
        onValueChange={({ items }) => {
          if (items[0]) select(items[0].appId)
        }}
        disabled={disabled}
        flex="1"
        minH="0"
      >
        <Box px="4" pt="5" pb="1">
          <Listbox.Label
            display="flex"
            gap="2"
            alignItems="center"
            mb="3"
            fontWeight="semibold"
          >
            <Library size={17} /> Installed games
            <Badge ml="auto" fontVariantNumeric="tabular-nums">
              {collection.size}
            </Badge>
          </Listbox.Label>
          <InputGroup startElement={<Search size={16} />}>
            <Input
              id="game-search"
              type="search"
              placeholder="Search by name or app ID"
              aria-label="Search by name or app ID"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault()
                  list.current?.focus()
                }
                if (!disabled && event.key === "Enter" && collection.firstValue)
                  select(Number(collection.firstValue))
              }}
              bg="#0b131e"
              borderColor="whiteAlpha.300"
              size="sm"
              rounded="md"
              _placeholder={{ color: "gray.400" }}
            />
          </InputGroup>
        </Box>

        <Listbox.Content
          ref={list}
          flex="1"
          maxH="none"
          px="2"
          py="2"
          gap="1"
          focusVisibleRing="inside"
        >
          <Listbox.Empty px="3" color="gray.400">
            {query.trim() ? "No games match this search." : "No games to show."}
          </Listbox.Empty>
          {options}
        </Listbox.Content>
      </Listbox.Root>
      <Switch.Root
        checked={showRedists}
        onCheckedChange={({ checked }) => setShowRedists(checked)}
        size="sm"
        px="4"
        py="3"
        justifyContent="space-between"
        borderTopWidth="1px"
        cursor="pointer"
      >
        <Switch.HiddenInput />
        <Switch.Label color="gray.300">Show redistributables</Switch.Label>
        <Switch.Control>
          <Switch.Thumb />
        </Switch.Control>
      </Switch.Root>
    </Flex>
  )
}
