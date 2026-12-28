import { Text, type TextProps } from "@chakra-ui/react"

export function StateMessage(props: TextProps) {
  return <Text w="full" textAlign="center" overflowWrap="anywhere" {...props} />
}
