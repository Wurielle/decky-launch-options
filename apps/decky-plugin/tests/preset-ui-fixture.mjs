import { VanillaMachine } from "@zag-js/vanilla"
import { dataURL } from "./source-module.mjs"

const jsx = dataURL(
  `export const Fragment='Fragment'; export const jsx=(type,props,key)=>({type,props,key}); export const jsxs=jsx;`,
)
const react = dataURL(
  `export const useState=init=>globalThis.__presetUI.useState(init); export const useRef=init=>globalThis.__presetUI.useRef(init); export const useEffect=(fn,deps)=>globalThis.__presetUI.useEffect(fn,deps); export const useMemo=fn=>fn(); export const useCallback=fn=>fn;`,
)
const ui = dataURL(
  `export const Tabs='Tabs', TextField='TextField', ButtonItem='ButtonItem', DialogBody='DialogBody', DialogButton='DialogButton', DialogButtonPrimary='DialogButtonPrimary', DialogFooter='DialogFooter', DialogHeader='DialogHeader', Field='Field', Focusable='Focusable', ModalRoot='ModalRoot', PanelSectionRow='PanelSectionRow', SteamSpinner='SteamSpinner', ConfirmModal='ConfirmModal', Menu='Menu', MenuItem='MenuItem'; export const Navigation={Navigate:path=>globalThis.__presetUI.navigations.push(path)}; export function showContextMenu(element){const menu={element,hidden:false,Hide(){this.hidden=true}};globalThis.__presetUI.menus.push(menu);return menu;} export function showModal(element){const modal={element,closed:false,Close(){this.closed=true}}; globalThis.__presetUI.modals.push(modal); return modal;}`,
)
const boundaries = {
  react,
  "react/jsx-runtime": jsx,
  "@decky/ui": ui,
  "@decky/api": dataURL(
    `export const fetchNoCors=(url)=>globalThis.__presetUI.fetcher(url); export const toaster={toast:data=>globalThis.__presetUI.notifications.push(data)};`,
  ),
  "launch-options-core/machines": import.meta
    .resolve("launch-options-core/machines"),
  "@zag-js/react": dataURL(
    `export const useMachine=(machine,props)=>globalThis.__presetUI.useMachine(machine,props);`,
  ),
  "@tanstack/react-query": dataURL(
    `export const useQuery=(options,client)=>globalThis.__presetUI.query(options,client); export const useQueries=({queries},client)=>queries.map(options=>useQuery(options,client));`,
  ),
  "./modal-scroll-content": dataURL(
    `export const ModalScrollContent='ModalScrollContent';`,
  ),
  "../../components/modal-scroll-content": dataURL(
    `export const ModalScrollContent='ModalScrollContent';`,
  ),
  "react-icons/fa": dataURL(
    `export const FaArrowUp='FaArrowUp', FaArrowDown='FaArrowDown', FaSyncAlt='FaSyncAlt', FaGlobe='FaGlobe', FaCheckCircle='FaCheckCircle', FaEllipsisV='FaEllipsisV';`,
  ),
  "../../components/launch-option-focus": dataURL(
    `export const LaunchOptionFocusProvider='LaunchOptionFocusProvider', useLaunchOptionFocus=()=>({}), LaunchOptionFocusList='LaunchOptionFocusList', LaunchOptionControls='LaunchOptionControls', LaunchOptionControl='LaunchOptionControl';`,
  ),
}

function harness(settings, catalogs = new Map()) {
  const cells = new WeakMap()
  let current, cursor
  const fixture = {
    services: { presetPersistence: { ready: Promise.resolve() } },
    modals: [],
    menus: [],
    navigations: [],
    notifications: [],
    writes: [],
    settings,
    catalogs,
    useState(init) {
      const i = cursor++
      current[i] ??= { value: typeof init === "function" ? init() : init }
      const cell = current[i]
      return [
        cell.value,
        (value) => {
          cell.value = typeof value === "function" ? value(cell.value) : value
        },
      ]
    },
    useRef(init) {
      const i = cursor++
      return (current[i] ??= { current: init })
    },
    useEffect(fn, deps) {
      const i = cursor++
      if (!current[i]) current[i] = { cleanup: fn(), deps }
    },
    useMachine(machine, props) {
      const i = cursor++
      if (!current[i]) {
        const actor = new VanillaMachine(machine, props)
        actor.start()
        current[i] = { actor, cleanup: () => actor.stop() }
      }
      return current[i].actor.service
    },
    query(options) {
      if (options.queryKey[0] === "preset-persistence-ready")
        return {
          data: true,
          isPending: fixture.restoring ?? false,
          isFetching: false,
        }
      const result = fixture.queryResult?.(options) ?? {
        data: catalogs.get(JSON.stringify(options.queryKey)),
        isPending: false,
        isFetching: false,
        refetch: async () => {},
      }
      if (options.queryKey[0] !== "app-presets" || !result.data) return result
      return {
        ...result,
        data: {
          ...result.data,
          presets: result.data.presets.filter(
            (preset) =>
              !preset.sourceAppid || preset.sourceAppid === options.queryKey[2],
          ),
        },
      }
    },
    render(element) {
      if (Array.isArray(element)) return element.flatMap(fixture.render)
      if (!element || typeof element !== "object") return [element]
      if (typeof element.type === "function") {
        const previous = current,
          oldCursor = cursor
        current = cells.get(element.props) ?? []
        cells.set(element.props, current)
        cursor = 0
        const tree = element.type(element.props)
        current = previous
        cursor = oldCursor
        return fixture.render(tree)
      }
      return [
        element,
        ...fixture.render(element.props.children),
        ...fixture.render(element.props.description),
        ...fixture.render(element.props.label),
        ...fixture.render(element.props.icon),
      ]
    },
    unmount(element) {
      for (const cell of cells.get(element.props) ?? []) cell?.cleanup?.()
    },
  }
  fixture.render = fixture.render.bind(fixture)
  globalThis.__presetUI = fixture
  return fixture
}

export { boundaries, harness, ui }
