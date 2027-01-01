import {
  Dropdown,
  Field,
  PanelSectionRow,
  SingleDropdownOption,
  ToggleField,
} from "@decky/ui"
import { useStore } from "@tanstack/react-store"
import type { DefaultTab, LaunchOptionSort } from "launch-options-core/adapters"
import { usePlugin } from "./plugin-provider"

const defaultTabOptions: Array<{ data: DefaultTab; label: string }> = [
  { data: "local", label: "Local" },
  { data: "active", label: "Active" },
]

const launchOptionSortOptions: Array<{
  data: LaunchOptionSort
  label: string
}> = [
  { data: "local-alphabetical", label: "Local - Alphabetical" },
  { data: "local-active", label: "Local - Active" },
  { data: "global-alphabetical", label: "Global - Alphabetical" },
  { data: "global-active", label: "Global - Active" },
]

export function PluginSettings() {
  const { preferences, store, onNotify, loading, services } = usePlugin()
  const save = (update: Parameters<typeof preferences.setState>[0]) => {
    const failed = () =>
      onNotify({
        tone: "error",
        title: "Unable to save plugin preferences",
        body: "Your plugin preferences could not be saved.",
      })
    try {
      services.platform
        .savePreferences(() => {
          if (services.lifecycle.active && services.settings.isActive())
            preferences.setState(update)
        })
        ?.catch(failed)
    } catch {
      failed()
    }
  }
  const {
    autoManageByScope,
    useHierarchy,
    showCommands,
    defaultTab,
    launchOptionSort,
  } = useStore(preferences)

  return (
    <>
      <PanelSectionRow>
        <Field childrenLayout="below" label="Home tab">
          <Dropdown
            rgOptions={defaultTabOptions}
            selectedOption={defaultTab}
            onChange={(option: SingleDropdownOption) => {
              save((state) => {
                state.defaultTab = option.data as DefaultTab
              })
            }}
          />
        </Field>
      </PanelSectionRow>
      <PanelSectionRow>
        <Field childrenLayout={"below"} label={"Sort launch options"}>
          <Dropdown
            rgOptions={launchOptionSortOptions}
            selectedOption={launchOptionSort}
            onChange={(option: SingleDropdownOption) => {
              save((state) => {
                state.launchOptionSort = option.data as LaunchOptionSort
              })
            }}
          />
        </Field>
      </PanelSectionRow>
      {store.capabilities.autoManage &&
        store.autoManageScopes.map((scope) => (
          <PanelSectionRow key={scope.id}>
            <ToggleField
              disabled={loading}
              checked={autoManageByScope[scope.id]}
              onChange={(value) => {
                save((state) => {
                  state.autoManageByScope[scope.id] = value
                })
              }}
              description={scope.description}
              label={scope.label}
              bottomSeparator={"none"}
            />
          </PanelSectionRow>
        ))}
      <PanelSectionRow>
        <ToggleField
          checked={useHierarchy}
          onChange={(value) => {
            save((state) => {
              state.useHierarchy = value
            })
          }}
          description={
            "Display launch options with a similar starting name in a tree structure"
          }
          label={"Enable hierarchy display"}
          bottomSeparator={"none"}
        />
      </PanelSectionRow>
      <PanelSectionRow>
        <ToggleField
          checked={showCommands}
          onChange={(value) => {
            save((state) => {
              state.showCommands = value
            })
          }}
          description={"Show on/off commands below each launch option"}
          label={"Show commands"}
          bottomSeparator={"none"}
        />
      </PanelSectionRow>
    </>
  )
}
