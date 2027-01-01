import { Alert, Text, type TextProps } from "@chakra-ui/react"
import type { ReactNode } from "react"

export function StateMessage(props: TextProps) {
  return <Text w="full" textAlign="center" overflowWrap="anywhere" {...props} />
}

export function ErrorBanner({
  message,
  children,
}: {
  message: string
  children: ReactNode
}) {
  return (
    <Alert.Root status="error" role="alert">
      <Alert.Description flex="1" minW="0" overflowWrap="anywhere">
        {message}
      </Alert.Description>
      {children}
    </Alert.Root>
  )
}
