import type { Settings, StoredSettings } from "../shared.ts"

export type LaunchOptionSort =
  | "local-alphabetical"
  | "local-active"
  | "global-alphabetical"
  | "global-active"

export type DefaultTab = "local" | "active"

export interface PreferencesState {
  autoManageByScope: Record<string, boolean>
  useHierarchy: boolean
  showCommands: boolean
  defaultTab: DefaultTab
  launchOptionSort: LaunchOptionSort
}

export interface OriginalLaunchOptionsBackup {
  id: string
  date: string
  command: string
}

export interface StoreAutoManageScope {
  id: string
  label: string
  description: string
  defaultEnabled: boolean
}

export interface StoreCapabilities {
  autoManage: boolean
  /** Re-enable through shared sync when the host has no edit-time Apply. */
  applyOnEnable?: boolean
  /** Applies composed arguments directly, without a managed launcher. */
  directCommand?: boolean
  manualApply: boolean
  revert: boolean
  reset: boolean
  originalLaunchOptions: boolean
  overrideCommand: boolean
  copyCommand: boolean
  backups: boolean
  listApps: boolean
}

export interface StoreAppSnapshot {
  appId: string
  profileKey: string
  autoManageScopeId: string
  currentCommand: string
  status: "loading" | "managed" | "unmanaged" | "unknown"
  isExactManagedCommand: boolean
  isAuthoritative: boolean
}

export interface StoreAppSummary {
  appId: string
  name: string
  autoManageScopeId: string
}

export interface StoreAdapter {
  readonly id: string
  readonly label: string
  readonly capabilities: StoreCapabilities
  readonly autoManageScopes: readonly StoreAutoManageScope[]

  toProfileKey(appId: string): string
  isLauncherReady(): Promise<boolean>
  getManagedCommand(): Promise<string | null>

  subscribeApp(
    appId: string,
    onSnapshot: (snapshot: StoreAppSnapshot) => void,
  ): () => void
  writeAppCommand(appId: string, command: string): Promise<void>

  // False means no write was issued. An unconfirmed write may have landed.
  // Compare both the live command and its scope before invoking the setter.
  writeAppCommandIfCurrent?(
    appId: string,
    expected: string,
    command: string,
    isEligible: () => boolean,
    expectedScopeId: string,
    // Record recovery provenance before a host's unload barrier can settle.
    onIssued?: () => void,
  ): Promise<boolean | "unconfirmed">

  listApps?(): Promise<StoreAppSummary[]>
  searchApps?(query: string): Promise<StoreAppSummary[]>
}

export interface Notification {
  tone: "info" | "success" | "error"
  title: string
  body?: string
}

export interface PlatformAdapter {
  loadSettings(): Promise<StoredSettings | null>
  saveSettings(settings: Settings): Promise<void>
  /** Saves retain top-level keys omitted by the normalized payload. */
  readonly retainsSettingsMetadata?: boolean
  subscribeExternalChanges?(onChange: () => void): () => void

  listBackups(profileKey: string): Promise<OriginalLaunchOptionsBackup[]>
  saveBackup(profileKey: string, command: string): Promise<void>
  deleteBackup(profileKey: string, backupId: string): Promise<void>
  deleteAllBackups(profileKey: string): Promise<void>

  getDebugLog(): Promise<string | null>

  preferences: {
    load(): Partial<PreferencesState>
    save(state: PreferencesState): void
  }

  formatExecutablePath(path: string): string
  readonly canPickFile?: boolean
  pickFile?(): Promise<string | null>
  copyToClipboard?(text: string): Promise<void>
}
