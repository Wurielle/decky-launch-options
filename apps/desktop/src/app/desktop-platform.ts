import { invoke } from "@tauri-apps/api/core"
import { copyCommand } from "launch-options-core/clipboard"
import { runnerCommand, type RunnerSnapshot } from "./runner"

export const getDebugLog = () => invoke<string | null>("get_debug_log")
export const pickFile = () => invoke<string | null>("pick_file")
export const pickLogFile = () => invoke<string | null>("pick_log_file")
export const readLogFile = (path: string) =>
  invoke<{ path: string; content: string; truncated: boolean }>(
    "read_log_file",
    { path },
  )

export const copyToClipboard = (text: string) =>
  navigator.clipboard.writeText(text)
export const copyRunnerCommand = (runner: RunnerSnapshot) =>
  copyCommand(
    { copyToClipboard },
    { copyCommand: true },
    runner.windowsCommand ?? runnerCommand,
  )

export function formatExecutablePath(path: string, linux: boolean) {
  if (!linux) return /\s/.test(path) ? `"${path}"` : path
  return /[^a-zA-Z0-9_@%+=:,./-]/.test(path)
    ? `'${path.split("'").join(`'"'"'`)}'`
    : path
}
