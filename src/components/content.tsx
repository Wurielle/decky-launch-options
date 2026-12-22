import {
  ButtonItem,
  Navigation,
  PanelSection,
  PanelSectionRow,
} from "@decky/ui"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { routes } from "../core/shared"
import { usePlugin } from "./plugin-provider"
import { DeveloperOptions } from "./developer-options"
import { PluginSettings } from "./plugin-settings"

function resetAncestorScrollPositions(element: HTMLElement | null) {
  const ownerDocument = element?.ownerDocument ?? document
  let current = element?.parentElement

  while (current && current !== ownerDocument.body) {
    if (current.scrollTop > 0 || current.scrollHeight > current.clientHeight) {
      current.scrollTop = 0
    }

    current = current.parentElement
  }

  ownerDocument.scrollingElement?.scrollTo({ top: 0 })
}

export function Content() {
  const contentRef = useRef<HTMLDivElement>(null)
  const { store, platform, onNotify } = usePlugin()
  const [command, setCommand] = useState<string | null>(null)

  useEffect(() => {
    void store
      .getManagedCommand()
      .then(setCommand, (error) =>
        console.error("DLO metadata unavailable", error),
      )
  }, [store])

  useLayoutEffect(() => {
    const resetScroll = () => resetAncestorScrollPositions(contentRef.current)

    resetScroll()
    const frame = window.requestAnimationFrame(resetScroll)

    return () => {
      window.cancelAnimationFrame(frame)
    }
  }, [])

  return (
    <>
      <div ref={contentRef} style={{ display: "none" }} />
      <PanelSection>
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            onClick={() => {
              Navigation.Navigate(routes.launchOptionsManagerItem("new"))
              Navigation.CloseSideMenus()
            }}
          >
            Manage launch options
          </ButtonItem>
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            onClick={() => {
              Navigation.Navigate(
                routes.environmentVariableMergesManagerItem("new"),
              )
              Navigation.CloseSideMenus()
            }}
          >
            Manage env. variable merges
          </ButtonItem>
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            disabled={
              !command ||
              !store.capabilities.copyCommand ||
              !platform.copyToClipboard
            }
            onClick={() => {
              if (!command || !platform.copyToClipboard) return

              platform.copyToClipboard(command).then(
                () => {
                  onNotify({
                    tone: "success",
                    title: "Copied to clipboard",
                    body: command,
                  })
                },
                () => {
                  onNotify({
                    tone: "error",
                    title: "Copy failed",
                    body: "Clipboard unavailable.",
                  })
                },
              )
            }}
          >
            Copy DLO command
          </ButtonItem>
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            onClick={() => {
              window.open(process.env.HOMEPAGE, "_blank")
            }}
          >
            README.md
          </ButtonItem>
        </PanelSectionRow>
        <PluginSettings />
        <DeveloperOptions />
      </PanelSection>
    </>
  )
}
