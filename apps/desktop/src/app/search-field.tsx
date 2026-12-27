import {
  HStack,
  Input,
  InputGroup,
  Kbd,
  type InputProps,
} from "@chakra-ui/react"
import { Search } from "lucide-react"

// Allow room for the placeholder even when the adjacent Add button has a label.
const narrowField = "@container (width < 20rem)"
const searchKey = {
  bg: "bg.indicator",
  color: "fg",
  fontFamily: "inherit",
  px: "1.5",
} as const

type SearchFieldProps = Pick<
  InputProps,
  "onKeyDown" | "placeholder" | "spellCheck" | "rounded"
> & {
  label: string
  value: string
  update: (value: string) => void
  shortcut?: boolean
}

export function SearchField({
  label,
  value,
  update,
  shortcut,
  ...props
}: SearchFieldProps) {
  const showHint = shortcut && !value
  return (
    <InputGroup
      flex="1"
      minW="0"
      containerType="inline-size"
      startElement={<Search size={16} color="var(--dlo-muted)" />}
      endElementProps={{ pointerEvents: "none" }}
      endElement={
        showHint && (
          <HStack
            as="span"
            aria-hidden="true"
            hideBelow="lg"
            css={{ [narrowField]: { display: "none" } }}
            gap="1"
            color="fg.muted"
            fontSize="sm"
          >
            <Kbd {...searchKey}>Ctrl</Kbd>
            <span>+</span>
            <Kbd {...searchKey}>F</Kbd>
          </HStack>
        )
      }
    >
      <Input
        type="search"
        autoComplete="off"
        bg="bg.control"
        borderColor="border"
        rounded="6px"
        fontSize="sm"
        id={shortcut ? "game-search" : undefined}
        aria-keyshortcuts={shortcut ? "Control+f Meta+f" : undefined}
        aria-label={label}
        placeholder={label}
        _placeholder={{ color: "fg.muted" }}
        pe={showHint ? { lg: "6rem" } : undefined}
        css={
          showHint ? { [narrowField]: { paddingInlineEnd: "3" } } : undefined
        }
        value={value}
        onChange={(event) => update(event.target.value)}
        {...props}
      />
    </InputGroup>
  )
}
