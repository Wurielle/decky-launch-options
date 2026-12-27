import { convertFileSrc, invoke } from "@tauri-apps/api/core"

export interface InstalledGame {
  appId: number
  name: string
  installDir: string
  libraryPath: string
  sizeOnDisk: number
  lastPlayed: number
  launchOptions: string
  isRedist: boolean
}

export interface LibrarySnapshot {
  steamPath: string
  activeUser: number
  ipcConnected: boolean
  ipcStatus: string
  canWrite: boolean
  games: InstalledGame[]
}

interface SaveResult {
  appId: number
  savedValue: string
  message: string
}

export const getLibrary = () => invoke<LibrarySnapshot>("get_library")

export const artworkUrl = (appId: number) =>
  convertFileSrc(String(appId), "artwork")

export const runApp = (appId: number) => invoke<void>("run_app", { appId })

export const openAppFolder = (appId: number) =>
  invoke<void>("open_app_folder", { appId })

export const readOptions = (appId: number, activeUser: number) =>
  invoke<string>("get_live_launch_options", { appId, activeUser })

export const saveOptions = (
  appId: number,
  activeUser: number,
  launchOptions: string,
  expectedValue: string,
) =>
  invoke<SaveResult>("save_launch_options", {
    appId,
    activeUser,
    launchOptions,
    expectedValue,
  })
