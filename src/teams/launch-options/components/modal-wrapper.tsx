import { DialogBody, DialogHeader, ModalRoot } from "@decky/ui"
import { ReactNode } from "react"
import { PluginProvider } from "../../../components/plugin-provider"

interface ModalWrapperProps {
  title: string
  children: ReactNode
  onClose: () => void
}

export function ModalWrapper({ title, children, onClose }: ModalWrapperProps) {
  return (
    <PluginProvider>
      <ModalRoot onCancel={onClose}>
        <DialogHeader>{title}</DialogHeader>
        <DialogBody>{children}</DialogBody>
      </ModalRoot>
    </PluginProvider>
  )
}
