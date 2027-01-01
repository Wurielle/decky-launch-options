import { readFileSync } from "node:fs"
import { compileFunction } from "node:vm"
import ts from "typescript"
import { hollow, portal } from "./launches.mjs"

export function compileView(path) {
  const file = new URL(
    "../../src/teams/launch-options/" + path,
    import.meta.url,
  )
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  })
  return compileFunction(outputText, ["exports", "require"])
}

const loadPage = compileView("views/[_appid]/index.tsx")
const loadWarning = compileView("components/inactive-auto-manage-warning.tsx")
const loadFocus = compileView("../../components/launch-option-focus.tsx")

// The journey owns both live machines. Render only the requested tab and
// leave Decky controls as props so clicks and edits use the page callbacks.
export function appPage(
  appid,
  { p, h, api },
  showModal,
  useConfirmation = () => {},
) {
  let tabs
  const jsx = (type, props) => {
    if (type === "tabs") tabs = props.tabs
    return { type, ...props }
  }
  const focus = {
    control: "value",
    setControl(control) {
      this.control = control
    },
  }
  const modules = {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    react: {
      useState: (initial) => [initial],
      useEffect() {},
      createContext: () => ({}),
      useContext: () => focus,
    },
    "@decky/ui": {
      useParams: () => ({ appid }),
      showModal,
      DialogButton: "dialogButton",
      Focusable: "focusable",
      NavEntryPositionPreferences: { PREFERRED_CHILD: "preferred" },
      Tabs: "tabs",
      ButtonItem: "button",
      ToggleField: "toggle",
      TextField: "input",
    },
    "../../components/launch-options-backups-modal": {
      LaunchOptionsBackupsModal: "backups",
    },
    "../../../../components/plugin-provider": {
      usePlugin: () => ({}),
      useConfirmation,
    },
    "@zag-js/react": {
      useMachine: (_, { appId }) => api ?? { [portal]: p, [hollow]: h }[appId],
    },
    "launch-options-core/machines": { connectAppLaunchOptions: (api) => api() },
  }
  const controls = {}
  loadFocus(controls, (id) => modules[id])
  modules["../../../components/launch-option-focus"] = controls
  const warning = {}
  loadWarning(warning, (id) => modules[id])
  modules["../../components/inactive-auto-manage-warning"] = warning
  const exports = {}
  loadPage(exports, (id) => modules[id] ?? {})
  return (title = "Advanced") => {
    tabs = undefined
    const page = exports.AppLaunchOptionsPage()
    page.type(page)
    const { content } = tabs.find((tab) => tab.title === title)
    return content.type(content).children.filter(Boolean)
  }
}
