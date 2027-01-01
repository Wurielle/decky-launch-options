import { readRunner, type RunnerSnapshot } from "./runner"
import { isSteamAccount } from "launch-options-core/account-preferences"
import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core"

export interface InstalledGame {
  appId: number
  name: string
  installDir: string
  libraryPath: string
  sizeOnDisk: number
  lastPlayed: number
  launchOptions: string
  isRedist: boolean
  shortcutId?: string
  readOnlyReason?: string
}

export const steamLabel = "Steam"
export const appSourceLabel = (app: InstalledGame) =>
  app.shortcutId ? "Shortcut" : steamLabel

export interface LibrarySnapshot {
  usesRunner?: boolean
  runner?: RunnerSnapshot
  steamPath: string
  activeUser: number
  ipcConnected: boolean
  ipcStatus: string
  canWrite: boolean
  games: InstalledGame[]
  shortcutWarning?: string
}

interface SaveResult {
  appId: number
  savedValue: string
  message: string
}

export async function getLibrary() {
  const library = await invoke<LibrarySnapshot>("get_library")
  if (!isSteamAccount(library.activeUser))
    return {
      ...library,
      activeUser: 0,
      canWrite: false,
      usesRunner: false,
      runner: undefined,
    }
  if (library.usesRunner)
    return { ...library, runner: await readRunner(library.activeUser) }
  return library
}

export const artworkUrl = (appId: number) =>
  convertFileSrc(String(appId), "artwork")

export const logoUrl = (appId: number) =>
  convertFileSrc(`logo-${appId}`, "artwork")

function target({ appId, shortcutId }: InstalledGame, activeUser: number) {
  return shortcutId ? { appId, activeUser, shortcutId } : { appId }
}

export const runApp = (
  app: InstalledGame,
  activeUser: number,
  managed = false,
) =>
  invoke<void>("run_app", {
    ...target(app, activeUser),
    ...(managed && isTauri() && { activeUser }),
  })

export const openAppFolder = (app: InstalledGame, activeUser: number) =>
  invoke<void>("open_app_folder", target(app, activeUser))

export const readOptions = (
  appId: number,
  activeUser: number,
  writable: boolean,
  shortcutId?: string,
) =>
  invoke<string>("get_live_launch_options", {
    appId,
    activeUser,
    // The browser fixture protocol has no live Steam client.
    ...(isTauri() && writable && !shortcutId && { requireAuthoritative: true }),
    ...(shortcutId && { shortcutId }),
  })

export const saveOptions = (
  appId: number,
  activeUser: number,
  launchOptions: string,
  expectedValue: string,
  expectedSettings?: string | null,
  shortcutId?: string,
) =>
  invoke<SaveResult>("save_launch_options", {
    appId,
    activeUser,
    launchOptions,
    expectedValue,
    expectedSettings,
    ...(shortcutId && { shortcutId }),
  })
