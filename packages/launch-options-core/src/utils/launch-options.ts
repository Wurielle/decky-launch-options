import {
  getEnabledLaunchOptionIds,
  launchOptionKey,
  ownValue,
} from "./settings.ts"
import type { LaunchOption, Profile } from "../shared.ts"
import type { LaunchOptionSort } from "../adapters/index.ts"

export type LaunchOptionScope = "local" | "global"

export interface HierarchicalLaunchOption {
  launchOption: LaunchOption
  displayName: string
  indentLevel: number
}

interface HierarchicalLaunchOptionNode {
  item: HierarchicalLaunchOption
  children: HierarchicalLaunchOptionNode[]
  isActive: boolean
  originalIndex: number
}

function compareLaunchOptionsAlphabetically(
  a: LaunchOption,
  b: LaunchOption,
): number {
  const name = a.name.localeCompare(b.name)
  if (name !== 0) return name

  const valueName = (a.valueName ?? "").localeCompare(b.valueName ?? "")
  if (valueName !== 0) return valueName

  const on = (a.on ?? "").localeCompare(b.on ?? "")
  if (on !== 0) return on

  return a.id.localeCompare(b.id)
}

// Switches may contribute a command in either position. A dropdown only
// contributes the selected choice's On command, never an unselected Off.
export function effectiveLaunchOptionCommand(
  item: LaunchOption,
  checked: boolean,
) {
  const command = checked ? item.on : item.valueId ? "" : item.off
  return typeof command === "string" ? command.trim() : ""
}

export function isLaunchOptionActive(item: LaunchOption, checked: boolean) {
  return !!effectiveLaunchOptionCommand(item, checked)
}

// Resolve against a snapshot, including drafts and apps with no profile.
// Filtering the catalog preserves definition order for equal priorities.
export function resolveLaunchOptions(
  options: LaunchOption[],
  profile?: Profile,
) {
  const checkedIds = getEnabledLaunchOptionIds(options, profile)
  const activeOptions = options.filter((item) => {
    const checked = checkedIds.has(item.id)
    // An untouched preset switch must not contribute even its Off command.
    if (
      item.requireExplicitSelection &&
      !checked &&
      ownValue(profile?.state, item.id) === undefined
    )
      return false
    return isLaunchOptionActive(item, checked)
  })
  return { checkedIds, activeOptions }
}

// One global default puts all siblings in the global section, even across tabs.
export function globalValueIds(options: LaunchOption[]) {
  return new Set(
    options
      .filter((item) => item.enableGlobally && item.valueId)
      .map((item) => item.valueId),
  )
}

export function isGlobalLaunchOption(
  item: LaunchOption,
  globalIds: Set<string>,
) {
  return item.valueId ? globalIds.has(item.valueId) : item.enableGlobally
}

type Active = (item: LaunchOption) => boolean

function sortLaunchOptions(
  options: LaunchOption[],
  sortMode: LaunchOptionSort,
  isActive: Active,
  sortActive: boolean = sortMode.endsWith("-active"),
): LaunchOption[] {
  return [...options].sort((a, b) => {
    if (sortActive) {
      const active = Number(isActive(b)) - Number(isActive(a))
      if (active !== 0) return active
    }

    return compareLaunchOptionsAlphabetically(a, b)
  })
}

function sortHierarchicalLaunchOptions(
  items: HierarchicalLaunchOption[],
  sortMode: LaunchOptionSort,
  isActive: Active,
): HierarchicalLaunchOption[] {
  if (!sortMode.endsWith("-active")) return items

  const roots: HierarchicalLaunchOptionNode[] = []
  const stack: HierarchicalLaunchOptionNode[] = []

  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    const node: HierarchicalLaunchOptionNode = {
      item,
      children: [],
      isActive: isActive(item.launchOption),
      originalIndex: index,
    }

    while (
      stack.length > 0 &&
      stack[stack.length - 1].item.indentLevel >= item.indentLevel
    ) {
      stack.pop()
    }

    if (stack.length > 0) {
      stack[stack.length - 1].children.push(node)
    } else {
      roots.push(node)
    }

    stack.push(node)
  }

  const sortNodes = (nodes: HierarchicalLaunchOptionNode[]): boolean => {
    let hasActiveNode = false

    for (const node of nodes) {
      node.isActive = sortNodes(node.children) || node.isActive
      hasActiveNode = node.isActive || hasActiveNode
    }

    nodes.sort((a, b) => {
      const active = Number(b.isActive) - Number(a.isActive)
      if (active !== 0) return active

      const alphabetical = compareLaunchOptionsAlphabetically(
        a.item.launchOption,
        b.item.launchOption,
      )
      if (alphabetical !== 0) return alphabetical

      return a.originalIndex - b.originalIndex
    })

    return hasActiveNode
  }

  const flattenNodes = (
    nodes: HierarchicalLaunchOptionNode[],
  ): HierarchicalLaunchOption[] => {
    const result: HierarchicalLaunchOption[] = []

    for (const node of nodes) {
      result.push(node.item)
      result.push(...flattenNodes(node.children))
    }

    return result
  }

  sortNodes(roots)
  return flattenNodes(roots)
}

export function toHierarchicalLaunchOptions(
  options: LaunchOption[],
  useHierarchy: boolean,
  sortMode: LaunchOptionSort,
  ...state:
    | [isActive: Active]
    | [appid: string, checked: (appid: string, id: string) => boolean]
): HierarchicalLaunchOption[] {
  const isActive: Active =
    state.length === 1
      ? state[0]
      : (item) => isLaunchOptionActive(item, state[1](state[0], item.id))
  if (!useHierarchy) {
    return sortLaunchOptions(options, sortMode, isActive).map((item) => ({
      launchOption: item,
      displayName: item.name,
      indentLevel: 0,
    }))
  }
  const alphabetical = sortLaunchOptions(options, sortMode, isActive, false)
  return sortHierarchicalLaunchOptions(
    buildHierarchy(alphabetical),
    sortMode,
    isActive,
  )
}

function buildHierarchy(options: LaunchOption[]): HierarchicalLaunchOption[] {
  const result: HierarchicalLaunchOption[] = []

  // Index candidates once in alphabetical order. A name can match several
  // ancestors, and the first depth-first visit still owns each descendant.
  const children = new Map<string, LaunchOption[]>()
  for (const { name } of options) children.set(name, [])
  for (const option of options) {
    const { name } = option
    for (let i = name.indexOf(" "); i >= 0; i = name.indexOf(" ", i + 1))
      children.get(name.slice(0, i))?.push(option)
  }

  const processed = new Set<string>()
  function visit(option: LaunchOption, depth: number, prefix?: string) {
    if (processed.has(option.id)) return
    processed.add(option.id)
    result.push({
      launchOption: option,
      displayName:
        prefix === undefined
          ? option.name
          : option.name.slice(prefix.length + 1).trim(),
      indentLevel: depth,
    })
    const matches = children.get(option.name)
    if (!matches) return
    children.delete(option.name)
    for (const child of matches) {
      visit(child, depth + 1, option.name)
    }
  }

  for (const option of options) visit(option, 0)
  return result
}

// Profile changes and search renders reuse the immutable catalog.
const childIndexes = new WeakMap<LaunchOption[], Map<string, Set<string>>>()

// Follow the same trees as the source tabs, even from Active, a search
// result or a flat view. A dropdown can bridge multiple trees through its
// siblings. Walk by control key so those edges cannot introduce cycles.
export function launchOptionChildren(options: LaunchOption[]) {
  const cached = childIndexes.get(options)
  if (cached) return cached
  const globalIds = globalValueIds(options)
  const sections = new Map<string, LaunchOption[]>()
  for (const item of options) {
    const section = JSON.stringify([
      item.group,
      isGlobalLaunchOption(item, globalIds),
    ])
    const items = sections.get(section) ?? []
    items.push(item)
    sections.set(section, items)
  }
  const children = new Map<string, Set<string>>()
  for (const items of sections.values()) {
    const parents: string[] = []
    for (const { launchOption, indentLevel } of buildHierarchy(
      items.sort(compareLaunchOptionsAlphabetically),
    )) {
      const key = launchOptionKey(launchOption)
      const parent = parents[indentLevel - 1]
      parents[indentLevel] = key
      if (!parent || parent === key) continue
      const keys = children.get(parent) ?? new Set<string>()
      keys.add(key)
      children.set(parent, keys)
    }
  }
  childIndexes.set(options, children)
  return children
}

/**
 * Count active launch options, treating valueId groups as at most 1.
 */
export function countActiveLaunchOptions(
  launchOptions: LaunchOption[],
  appid: string,
  getAppLaunchOptionState: (appid: string, launchOptionId: string) => boolean,
  filter?: (item: LaunchOption) => boolean,
): number {
  const filtered = filter ? launchOptions.filter(filter) : launchOptions
  const countedValueIds = new Set<string>()
  let count = 0

  for (const item of filtered) {
    if (!isLaunchOptionActive(item, getAppLaunchOptionState(appid, item.id)))
      continue

    if (item.valueId) {
      if (countedValueIds.has(item.valueId)) continue
      countedValueIds.add(item.valueId)
    }

    count++
  }

  return count
}
