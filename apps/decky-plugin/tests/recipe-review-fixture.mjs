import assert from "node:assert/strict"
import { beforeEach } from "node:test"
import { readFile } from "node:fs/promises"
import ts from "typescript"
import { produce } from "immer"
import { sourceModule as graphModule } from "./source-module.mjs"
import { defaultEnvironmentVariableMerges } from "launch-options-core/shared"

import { VanillaMachine } from "@zag-js/vanilla"
import { settle } from "launch-options-core/testing/machine"

const fileURL = (name) => new URL(`../${name}`, import.meta.url)
const dataURL = (source) =>
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
async function sourceModule(name, imports) {
  let source = ts.transpileModule(await readFile(fileURL(name), "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText
  for (const [from, to] of Object.entries(imports))
    source = source.replaceAll(`"${from}"`, JSON.stringify(to))
  return dataURL(source)
}

// Render the dialog and shared confirmation hook against a vanilla Zag actor.
// Stub React, Decky's modal host and the settings persistence boundary.
const jsx = dataURL(
  `export const Fragment = 'Fragment'; export const jsx = (type,props,key) => ({type,props,key}); export const jsxs = jsx;`,
)
const react = dataURL(`
  export const useRef = () => ({current:null});
  export const useState = initial => [initial, () => {}];
  export const createContext = () => ({
    Provider: ({value, children}) => {
      globalThis.__dloRecipeFixture.plugin = value;
      return children;
    },
  });
  export const useContext = () => globalThis.__dloRecipeFixture.plugin;
  export const useMemo = fn => fn();
  export const useEffect = fn => fn();
`)
const ui = dataURL(`
  export const ConfirmModal='ConfirmModal', DialogBody='DialogBody', DialogButton='DialogButton', DialogButtonPrimary='DialogButtonPrimary', DialogFooter='DialogFooter', DialogHeader='DialogHeader', Focusable='Focusable', ModalRoot='ModalRoot';
  export function showModal(element) { const modal={element,closed:false,Close(){this.closed=true}}; globalThis.__dloRecipeFixture.modals.push(modal); return modal; }
`)
const stateMessage = await sourceModule("src/components/state-message.tsx", {
  "react/jsx-runtime": jsx,
})
const tabLoading = await sourceModule("src/components/tab-loading.tsx", {
  "react/jsx-runtime": jsx,
  "@decky/ui": dataURL(`export const SteamSpinner='SteamSpinner';`),
})
const provider = await sourceModule("src/components/plugin-provider.tsx", {
  react,
  "react/jsx-runtime": jsx,
  "@decky/ui": ui,
  "@decky/api": dataURL(
    `export const toaster = {toast: notice => globalThis.__dloRecipeFixture.notifications.push(notice)};`,
  ),
  "@tanstack/react-store": dataURL(
    `export const useStore = (store, select = value => value) => select(store.state);`,
  ),
  "../adapters/decky": dataURL(
    `export const platformAdapter = {}, storeAdapter = {};`,
  ),
  "../stores": dataURL(`
    export const launchOptionsSyncService = {}, preferencesStore = {};
    export const settingsService = {
      readOnly: {get state(){return globalThis.__dloRecipeFixture.readOnly}},
      load: async () => globalThis.__dloRecipeFixture.settings,
      store: {get state(){return globalThis.__dloRecipeFixture.settings}, subscribe: () => () => {}},
      persisted: () => globalThis.__dloRecipeFixture.settings,
      committedSettings: error => globalThis.__dloRecipeFixture.service?.committedSettings(error),
      lateCommit: error => globalThis.__dloRecipeFixture.service?.lateCommit(error),
      lateWarning: error => globalThis.__dloRecipeFixture.service?.lateWarning(error),
      isActive: () => globalThis.__dloRecipeFixture.service?.isActive() ?? true,
      update: mutate => globalThis.__dloRecipeFixture.update(mutate),
    };
  `),
})
const { PluginProvider } = await import(provider)
const platformModule = (platform) =>
  dataURL(`export const deckyRecipePlatform = ${JSON.stringify(platform)};`)
export async function dialogForPlatform(platform) {
  const url = await sourceModule("src/components/batch-add-launch-options.tsx", {
    "../utils/recipe-environment": platformModule(platform),
    "launch-options-core/shared": import.meta
      .resolve("launch-options-core/shared"),
    "launch-options-core/machines": import.meta
      .resolve("launch-options-core/machines"),
    "@zag-js/react": dataURL(
      `export const useMachine = (machine, props) => globalThis.__dloRecipeFixture.useMachine(machine, props);`,
    ),
    "./plugin-provider": provider,
    react,
    "react/jsx-runtime": jsx,
    "@decky/ui": ui,
    "react-icons/fa": dataURL(`export const FaGlobe='FaGlobe';`),
    "./modal-scroll-content": dataURL(
      `export const ModalScrollContent='ModalScrollContent';`,
    ),
    "./state-message": stateMessage,
  })
  return import(url)
}
const dialog = await dialogForPlatform("linux")

const { StoreRecipes } = await import(
  await sourceModule("src/teams/recipe-store/store-recipes.tsx", {
    "./catalog": await graphModule("src/teams/recipe-store/catalog.ts", {
      "../../utils/recipe-environment.ts": platformModule("linux"),
    }),
    "launch-options-core/shared": import.meta
      .resolve("launch-options-core/shared"),
    "../../components/plugin-provider": provider,
    "@decky/api": dataURL(
      `export const fetchNoCors = () => { throw new Error('Unexpected network call'); };`,
    ),
    "@decky/ui": dataURL(
      `export * from '${ui}'; export const ButtonItem='ButtonItem', Field='Field', PanelSectionRow='PanelSectionRow', SteamSpinner='SteamSpinner', TextField='TextField';`,
    ),
    "@tanstack/react-query": dataURL(
      `export const useQuery = options => ({data:options.select(globalThis.__dloRecipeFixture.catalog),isPending:false,isFetching:false});`,
    ),
    react,
    "react/jsx-runtime": jsx,
    "react-icons/fa": dataURL(`export const FaSyncAlt='FaSyncAlt';`),
    "../../components/launch-option-focus": dataURL(
      `export const LaunchOptionControl='LaunchOptionControl', LaunchOptionControls='LaunchOptionControls', LaunchOptionFocusList='LaunchOptionFocusList';`,
    ),
    "../../components/state-message": stateMessage,
    "../../components/tab-loading": tabLoading,
  })
)

let fixture
beforeEach((t) => {
  globalThis.window = new EventTarget()
  fixture = {
    readOnly: false,
    settings: {
      profiles: {},
      launchOptions: [],
      environmentVariableMerges: structuredClone(
        defaultEnvironmentVariableMerges,
      ),
    },
    writes: [],
    modals: [],
    notifications: [],
    useMachine(machine, props) {
      const review = fixture.modals[0]
      if (!review.actor) {
        review.actor = new VanillaMachine(machine, props)
        review.actor.start()
        t.after(() => review.actor.stop())
      }
      return review.actor.service
    },
    async update(mutate) {
      fixture.settings = produce(fixture.settings, mutate)
      fixture.writes.push(structuredClone(fixture.settings))
    },
  }
  globalThis.__dloRecipeFixture = fixture
  nodes(PluginProvider({ children: null }))
})

function nodes(element) {
  if (Array.isArray(element)) return element.flatMap(nodes)
  if (!element || typeof element !== "object") return [element]
  if (typeof element.type === "function")
    return nodes(element.type(element.props))
  return [element, ...nodes(element.props.children)]
}
function openRecipe(recipe) {
  dialog.importRecipe(recipe)
  return nodes(fixture.modals[0].element)
}
const button = (tree, label) =>
  tree.find((node) => node?.props?.children === label)
async function click(tree, label) {
  const { props } = button(tree, label)
  assert.ok(!props.disabled)
  props.onClick()
  await settle()
  if (!fixture.modals[0].closed) return nodes(fixture.modals[0].element)
}

export { fixture, dialog, nodes, openRecipe, button, click, StoreRecipes }
