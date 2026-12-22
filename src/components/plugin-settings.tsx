import {
  Dropdown,
  Field,
  PanelSectionRow,
  SingleDropdownOption,
  ToggleField,
} from "@decky/ui"
import { useStore } from "@tanstack/react-store"
import { launchOptionSortOptions, settingsStore } from "../stores"
import type { LaunchOptionSort } from "../core/adapters"
import { storeAdapter } from "../adapters/decky"

export function PluginSettings() {
  const autoManageByScope = useStore(
    settingsStore,
    (state) => state.autoManageByScope,
  )
  const useHierarchy = useStore(settingsStore, (state) => state.useHierarchy)
  const showCommands = useStore(settingsStore, (state) => state.showCommands)
  const launchOptionSort = useStore(
    settingsStore,
    (state) => state.launchOptionSort,
  )

  return (
    <>
      <PanelSectionRow>
        <Field childrenLayout={"below"} label={"Sort launch options"}>
          <Dropdown
            rgOptions={launchOptionSortOptions}
            selectedOption={launchOptionSort}
            onChange={(option: SingleDropdownOption) => {
              settingsStore.setState((state) => {
                state.launchOptionSort = option.data as LaunchOptionSort
              })
            }}
          />
        </Field>
      </PanelSectionRow>
      {storeAdapter.autoManageScopes.map((scope) => (
        <PanelSectionRow key={scope.id}>
          <ToggleField
            checked={autoManageByScope[scope.id]}
            onChange={(value) => {
              settingsStore.setState((state) => {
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
            settingsStore.setState((state) => {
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
            settingsStore.setState((state) => {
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
