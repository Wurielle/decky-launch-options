import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

const root = resolve(import.meta.dirname, "../../..")
const desktop = "apps/desktop"
const native = desktop + "/src-tauri"

// Edit only the version token. In particular Cargo.lock contains many
// unrelated packages with the same version as the app.
const jsonVersion = /("version"\s*:\s*)"([^"\r\n]+)"/g
const files = [
  ["package.json", jsonVersion],
  [desktop + "/package.json", jsonVersion],
  [native + "/tauri.conf.json", jsonVersion],
  [
    native + "/Cargo.toml",
    /^(\[package\]\r?\nname = "launch-options"\r?\nversion = )"([^"\r\n]+)"/gm,
  ],
  [
    native + "/Cargo.lock",
    /^(\[\[package\]\]\r?\nname = "launch-options"\r?\nversion = )"([^"\r\n]+)"/gm,
  ],
]

function metadata() {
  return files.map(([name, pattern]) => {
    const path = resolve(root, name)
    const text = readFileSync(path, "utf8")
    const matches = [...text.matchAll(pattern)]
    if (
      matches.length !== 1 ||
      (name.endsWith(".json") && JSON.parse(text).version !== matches[0][2])
    )
      throw new Error("Expected one app version in " + name)
    return { name, path, text, pattern, version: matches[0][2] }
  })
}

function validate(version) {
  // Match the channels in .releaserc.json and WiX's numeric field limits.
  const parts =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:alpha|beta|rc)\.(?:0|[1-9]\d*))?$/.exec(
      version,
    )
  if (!parts || +parts[1] > 255 || +parts[2] > 255 || +parts[3] > 65535)
    throw new Error("Invalid release version: " + version)
}

export function checkVersion(tag) {
  const [plugin, ...copies] = metadata()
  const version = plugin.version
  validate(version)
  for (const file of copies) {
    if (file.version !== version)
      throw new Error(
        `Expected matching desktop version ${version} in ${file.name}, found ${file.version}.`,
      )
  }
  if (tag !== undefined && tag !== "v" + version)
    throw new Error("Expected release tag v" + version)
  return version
}

function sync(version) {
  validate(version)
  for (const file of metadata()) {
    if (file.version !== version)
      writeFileSync(
        file.path,
        file.text.replace(file.pattern, `$1"${version}"`),
      )
  }
  return checkVersion()
}

if (import.meta.main) {
  const [command, value, ...extra] = process.argv.slice(2)
  if (!extra.length && command === "check") console.log(checkVersion(value))
  else if (!extra.length && command === "sync" && value)
    console.log(sync(value))
  else throw new Error("Usage: version.mjs check [v<version>] | sync <version>")
}
