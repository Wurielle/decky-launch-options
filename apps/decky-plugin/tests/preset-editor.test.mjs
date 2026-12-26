import assert from "node:assert/strict"
import test from "node:test"
import { launchOptionFactory, profileFactory } from "launch-options-core/shared"
import {
  connect,
  launchOptionEditorMachine,
} from "launch-options-core/machines/launch-option-editor"
import { setup, profileKey } from "launch-options-core/testing/core"
import { startMachine, settle } from "launch-options-core/testing/machine"
import { dataURL, sourceModule } from "./source-module.mjs"

const controls = {
  "react/jsx-runtime": dataURL(
    `export const Fragment='fragment',jsx=(type,props,key)=>({type,props,key}),jsxs=jsx`,
  ),
  react: dataURL(
    `export const useState=value=>[value,()=>{}],useCallback=fn=>fn`,
  ),
  "@decky/ui": dataURL(
    `export const DialogButton="DialogButton",Dropdown="Dropdown",Field="Field",Focusable="Focusable",TextField="TextField",Toggle="Toggle",ToggleField="ToggleField"`,
  ),
  "@tanstack/react-store": dataURL("export const useStore=()=>{}"),
  "react-icons/fa": dataURL(
    `export const FaArrowUp="up",FaArrowDown="down",FaChevronDown="more",FaChevronUp="less"`,
  ),
  "./launch-option-focus": dataURL(
    `export const LaunchOptionControl="control",LaunchOptionControls="controls",LaunchOptionFocusProvider="focus",useLaunchOptionFocus=()=>({setControl:()=>{}})`,
  ),
  "./launch-option-action-button": dataURL(
    `export const LaunchOptionActionButton="menu"`,
  ),
  "./plugin-provider": dataURL(
    "export const useConfirmation=()=>{},usePlugin=()=>{}",
  ),
  "launch-options-core/machines/launch-option-editor": import.meta
    .resolve("launch-options-core/machines/launch-option-editor"),
}
const { DropdownValueList } = await import(
  await sourceModule("src/components/dropdown-value-list.tsx", controls)
)
const { LaunchOptionFields } = await import(
  await sourceModule("src/components/launch-option-fields.tsx", controls)
)
function render(node) {
  if (Array.isArray(node)) return node.flatMap(render)
  if (typeof node?.type === "function") return render(node.type(node.props))
  if (!node?.props) return [node]
  return [node, ...render(node.props.children)]
}

const { createPresetActions } = await import(
  await sourceModule("src/teams/app-presets/actions.ts")
)
const option = (id, fallbackValue = false) =>
  launchOptionFactory({
    id,
    name: "Quality",
    valueId: "quality",
    valueName: id,
    fallbackValue,
  })

async function mixedEditor(t, fallback = false) {
  const { platform, settings, store } = setup(t)
  platform.data.launchOptions = [option("low"), option("high", fallback)]
  platform.data.profiles = {
    [profileKey]: profileFactory({ state: { high: true } }),
  }
  await settings.load()
  await createPresetActions(settings.update, store).savePresetRecipe(
    [option("preset", true)],
    [],
  )
  const { api } = startMachine(t, launchOptionEditorMachine, connect, {
    mode: "edit",
    launchOptionId: "low",
    settings,
  })
  const options = () => settings.store.state.launchOptions
  assert.equal(options()[0].id, "preset")
  assert.equal(options()[0].requireExplicitSelection, true)
  return { settings, api, options }
}

test("duplicating an ordinary value after inert imports preserves implicit and explicit selections", async (t) => {
  const { api, settings, options } = await mixedEditor(t)
  assert.equal(settings.actions.getAppLaunchOptionState("other", "low"), true)
  api().duplicateValue("high")
  await settle()
  assert.equal(options().length, 4)
  assert.equal(options()[1].id, "low")
  assert.equal(options()[2].requireExplicitSelection, undefined)
  assert.equal(settings.actions.getAppLaunchOptionState("other", "low"), true)
  assert.equal(
    settings.actions.getAppLaunchOptionState(profileKey, "high"),
    true,
  )
})

test("inert values cannot claim a default through inline, individual, or direct edits", async (t) => {
  const { api, settings, options } = await mixedEditor(t, true)
  const preset = options()[0]
  const individual = startMachine(t, launchOptionEditorMachine, connect, {
    settings,
    mode: "edit",
    launchOptionId: "preset",
    commonOnly: false,
    syncCommonFields: false,
  })
  const disabled = { checked: false, disabled: true, requiresSelection: true }
  assert.deepEqual(api().fallbackControl(preset), disabled)
  assert.deepEqual(
    individual.api().fallbackControl({ ...preset, fallbackValue: true }),
    disabled,
  )
  individual.api().toggleAdvanced()
  await settle()
  const rows = render(DropdownValueList({ api: api() }))
  const presetRow = rows.find((node) => node?.key === "preset")
  const inline = render(presetRow).find((node) => node?.type === "Toggle").props
  assert.equal(inline.disabled, true)
  assert.equal(inline.value, false)
  assert.ok(!render(presetRow).includes("Default"))
  assert.match(
    render(presetRow.props.description).join(""),
    /requires explicit selection/i,
  )
  assert.ok(
    render(rows.find((node) => node?.key === "high")).includes("Default"),
  )
  const field = render(LaunchOptionFields({ api: individual.api() })).find(
    (node) => node?.props?.label === "Set as fallback value",
  ).props
  assert.equal(field.checked, false)
  assert.equal(field.disabled, true)
  assert.match(field.description, /requires explicit selection/i)
  // Even a retained callback cannot override the eligible default.
  inline.onChange(true)
  field.onChange(true)
  await settle()
  settings.actions.updateLaunchOption(preset, "fallbackValue", true)
  await settings.flush()
  assert.deepEqual(
    options()
      .filter((item) => item.fallbackValue)
      .map((item) => item.id),
    ["high"],
  )
  assert.equal(settings.actions.getAppLaunchOptionState("other", "high"), true)
  api().setFallback("low", true)
  await settle()
  assert.equal(settings.actions.getAppLaunchOptionState("other", "low"), true)
})

test("a legacy fallback flag on an inactive sibling never promotes a copy", async (t) => {
  const { api, settings, options } = await mixedEditor(t)
  await settings.update((draft) => {
    draft.launchOptions[0].fallbackValue = true
  })
  await settle()
  assert.equal(options()[0].fallbackValue, true)
  api().duplicateValue("high")
  await settle()
  assert.equal(options().length, 4)
  assert.equal(settings.actions.getAppLaunchOptionState("other", "low"), true)
})

test("an entirely inactive dropdown has no default after import or duplicate", async (t) => {
  const { settings, store } = setup(t)
  await settings.load()
  await createPresetActions(settings.update, store).savePresetRecipe(
    [option("preset", true)],
    [],
  )
  const { api } = startMachine(t, launchOptionEditorMachine, connect, {
    settings,
    mode: "edit",
    launchOptionId: "preset",
  })
  api().duplicateValue("preset")
  await settle()
  assert.equal(settings.store.state.launchOptions.length, 2)
  for (const item of settings.store.state.launchOptions) {
    assert.equal(
      settings.actions.getAppLaunchOptionState("other", item.id),
      false,
    )
    assert.equal(api().fallbackControl(item).disabled, true)
    assert.equal(api().fallbackControl(item).checked, false)
  }
})
