import { Alert, Portal } from "@chakra-ui/react"
import type { Notification } from "launch-options-core/adapters"
import { useEffect, useState } from "react"
import { desktopFont } from "./theme"

export function Toast({ title, body, tone }: Notification) {
  return (
    <Portal>
      <Alert.Root
        data-live-announcer=""
        role={tone === "success" ? "status" : "alert"}
        status={tone}
        position="fixed"
        top="8"
        left="50%"
        transform="translateX(-50%)"
        w="max-content"
        maxW="calc(100vw - 2rem)"
        zIndex="toast"
        shadow="lg"
        fontFamily={desktopFont}
        pointerEvents="none"
      >
        <Alert.Indicator />
        <Alert.Content minW="0" overflowWrap="anywhere">
          <Alert.Description>{title}</Alert.Description>
          {body && <Alert.Description lineClamp={3}>{body}</Alert.Description>}
        </Alert.Content>
      </Alert.Root>
    </Portal>
  )
}

export function useToast() {
  const [notice, setNotice] = useState<{ id: number; message: Notification }>()
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(undefined), 2500)
    return () => window.clearTimeout(timer)
  }, [notice])
  return {
    notify: (message: Notification) =>
      setNotice((prev) => ({ id: (prev?.id ?? 0) + 1, message })),
    toast: notice && <Toast key={notice.id} {...notice.message} />,
  }
}
