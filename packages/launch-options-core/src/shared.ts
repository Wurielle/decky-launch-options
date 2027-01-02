import { v4 as uuid } from "uuid"

export const batchCreateLaunchOptionsEventType = "dlo-add-launch-options"
export const importRecipeEventType = "dlo-add-recipe"
export const getLaunchOptionsEventType = "dlo-get-launch-options"
export const setAppLaunchOptionsEventType = "dlo-set-app-launch-options"
export const getAppLaunchOptionsEventType = "dlo-get-app-launch-options"

export const routes = {
  recipeStore: () => "/launch-options-store",
  recipeStores: () => "/launch-options-store/stores",
  appLaunchOptions: (appid: number | string = ":appid") =>
    `/launch-options/${appid}`,
  launchOptionsManagerItem: (page: number | string = ":page") =>
    `/launch-options-manager/${page}`,
  environmentVariableMergesManagerItem: (page: number | string = ":page") =>
    `/environment-variable-merges-manager/${page}`,
}

// Imported IDs may contain route separators or equal the Create page's "new".
export const managerItemKey = (id: string) =>
  `item-${encodeURIComponent(JSON.stringify(id).slice(1, -1))}`

export const profileFactory = (profile: Partial<Profile> = {}): Profile => ({
  state: {},
  originalLaunchOptions: "",
  ...profile,
})

// An omitted recipe ID requests a new item. Keep malformed IDs invalid through
// preview so the save can explain the error instead of overwriting a string ID.
function recipeItemId(id: unknown) {
  if (id === undefined) return uuid()
  return typeof id === "string" ? id : ""
}

export const launchOptionFactory = (
  launchOption: Partial<LaunchOption> = {},
): LaunchOption => ({
  // Note: do not spread as launchOptions can be provided by third-party plugins
  id: recipeItemId(launchOption.id),
  name: launchOption.name || "",
  on: typeof launchOption.on === "string" ? launchOption.on : "",
  off: typeof launchOption.off === "string" ? launchOption.off : "",
  enableGlobally: launchOption.enableGlobally || false,
  // Keep malformed third-party groups visible to batch validation, even falsy ones.
  group: launchOption.group === undefined ? "" : launchOption.group,
  valueId: launchOption.valueId || "",
  valueName: launchOption.valueName || "",
  fallbackValue: launchOption.fallbackValue || false,
  priority: launchOption.priority || 0,
  ...(launchOption.requireExplicitSelection
    ? { requireExplicitSelection: true }
    : {}),
  ...(launchOption.source ? { source: { ...launchOption.source } } : {}),
})

export const environmentVariableMergeFactory = (
  environmentVariableMerge: Partial<EnvironmentVariableMerge> = {},
): EnvironmentVariableMerge => ({
  id: recipeItemId(environmentVariableMerge.id),
  name: environmentVariableMerge.name || "",
  delimiter: environmentVariableMerge.delimiter ?? "",
})

export const defaultEnvironmentVariableMerges: EnvironmentVariableMerge[] = [
  { id: "winedlloverrides", name: "WINEDLLOVERRIDES", delimiter: ";" },
  { id: "mangohud-config", name: "MANGOHUD_CONFIG", delimiter: "," },
  { id: "dxvk-config", name: "DXVK_CONFIG", delimiter: ";" },
  { id: "vkd3d-config", name: "VKD3D_CONFIG", delimiter: "," },
  { id: "dxvk-hud", name: "DXVK_HUD", delimiter: "," },
  { id: "radv-perftest", name: "RADV_PERFTEST", delimiter: "," },
]

export type Profile = {
  state: Record<string, boolean>
  originalLaunchOptions: string
  disableAutoManageLaunchOptions?: boolean
  overrideCommandEnabled?: boolean
  overrideCommand?: string
}

export type LaunchOption = {
  /** Suppress implicit defaults (and unselected off commands) until selected. */
  requireExplicitSelection?: boolean
  source?: {
    storeKey: string
    recipeId: string
    launchOptionId: string
  }
  id: string
  name: string
  on: string
  off: string
  enableGlobally: boolean
  group: string
  valueId: string
  valueName: string
  fallbackValue: boolean
  priority: number
}

export type EnvironmentVariableMerge = {
  id: string
  name: string
  delimiter: string
}

export type RecipeEnvironment = "windows" | "linux" | "decky"

export type Recipe = {
  id?: string
  name: string
  environments?: string[]
  launchOptions?: Partial<LaunchOption>[]
  environmentVariableMerges?: (Omit<EnvironmentVariableMerge, "id"> & {
    id?: string
  })[]
}

// Keep future host IDs in the catalog, but never let a malformed list grant
// access. Third-party events can bypass the catalog parser.
export function validRecipeEnvironments(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false
  for (const id of value)
    if (typeof id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id))
      return false
  return true
}

export function supportsRecipeEnvironment(
  recipe: Partial<Recipe>,
  environment: RecipeEnvironment,
  platform?: "windows" | "linux",
) {
  if (!recipe || typeof recipe !== "object") return false
  if (!("environments" in recipe)) return true
  const { environments } = recipe
  if (
    !validRecipeEnvironments(environments) ||
    !environments.includes(environment)
  )
    return false
  return (
    environment !== "decky" ||
    ((platform === "windows" || platform === "linux") &&
      environments.includes(platform))
  )
}

export type Settings = {
  /** Shared control keys, kept separate from imported definitions and profiles. */
  hiddenLaunchOptions?: string[]
  profiles: Record<string, Profile>
  launchOptions: LaunchOption[]
  environmentVariableMerges: EnvironmentVariableMerge[]
}

export type StoredSettings = Partial<Settings> & {
  /** Compatibility with settings saved before the property was renamed. */
  envVariableMerges?: EnvironmentVariableMerge[]
}
