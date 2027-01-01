import type { PluginServices } from "../../../stores"
import { DialogBody, DialogHeader, ModalRoot } from "@decky/ui"
import { ReactNode } from "react"
import { PluginProvider } from "../../../components/plugin-provider"

interface ModalWrapperProps {
  services: PluginServices
  title: string
  children: ReactNode
  onClose: () => void
}

export function ModalWrapper({
  services,
  title,
  children,
  onClose,
}: ModalWrapperProps) {
  return (
    <PluginProvider services={services}>
      <ModalRoot onCancel={onClose}>
        <DialogHeader>{title}</DialogHeader>
        <DialogBody>{children}</DialogBody>
      </ModalRoot>
    </PluginProvider>
  )
}
