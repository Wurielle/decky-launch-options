import { ButtonItem, PanelSectionRow, showModal } from "@decky/ui"
import { useState } from "react"
import { FaChevronDown, FaChevronUp } from "react-icons/fa"
import { debugLaunchOptions } from "../debug-launch-options"
import { batchCreateLaunchOptionsEventType } from "launch-options-core/shared"
import { DebugLogModal } from "./debug-log-modal"
import { BrowseLogsButton } from "./browse-logs-button"
import { PluginProvider, usePlugin } from "./plugin-provider"

export function DeveloperOptions() {
  const { services } = usePlugin()
  const [showMore, setShowMore] = useState(false)

  return (
    <>
      <PanelSectionRow>
        <ButtonItem
          layout="below"
          onClick={() => {
            setShowMore((value) => !value)
          }}
        >
          {showMore ? <FaChevronUp /> : <FaChevronDown />}
        </ButtonItem>
      </PanelSectionRow>
      {showMore && (
        <>
          <PanelSectionRow>
            <ButtonItem
              layout="below"
              onClick={() => {
                const modalResult = showModal(
                  <PluginProvider services={services}>
                    <DebugLogModal onClose={() => modalResult.Close()} />
                  </PluginProvider>,
                )
              }}
            >
              Open run log
            </ButtonItem>
          </PanelSectionRow>
          <PanelSectionRow>
            <BrowseLogsButton />
          </PanelSectionRow>
          <PanelSectionRow>
            <ButtonItem
              layout="below"
              onClick={() => {
                window.dispatchEvent(
                  new CustomEvent(batchCreateLaunchOptionsEventType, {
                    detail: debugLaunchOptions,
                  }),
                )
              }}
            >
              Debug launch options
            </ButtonItem>
          </PanelSectionRow>
        </>
      )}
    </>
  )
}
