import {
  Dropdown,
  Field,
  PanelSectionRow,
  SingleDropdownOption,
  ToggleField,
} from "@decky/ui"
import { useStore } from "@tanstack/react-store"
import { launchOptionSortOptions, preferencesStore } from "../stores"
import type { LaunchOptionSort } from "../core/adapters"
import { storeAdapter } from "../adapters/decky"

export function PluginSettings() {
  const autoManageByScope = useStore(
    preferencesStore,
    (state) => state.autoManageByScope,
  )
  const useHierarchy = useStore(preferencesStore, (state) => state.useHierarchy)
  const showCommands = useStore(preferencesStore, (state) => state.showCommands)
  const launchOptionSort = useStore(
    preferencesStore,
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
              preferencesStore.setState((state) => {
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
              preferencesStore.setState((state) => {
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
            preferencesStore.setState((state) => {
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
            preferencesStore.setState((state) => {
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
