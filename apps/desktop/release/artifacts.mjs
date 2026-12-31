import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  appendFileSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
const native = join(root, "src-tauri")
const action = process.argv[2]
const unsigned = action === "unsigned"
const output = join(root, unsigned ? "dist-unsigned" : "dist-release")
const releases =
  "https://github.com/Wurielle/decky-launch-options/releases/download"
const config = JSON.parse(readFileSync(join(native, "tauri.conf.json")))
const version = config.version
const tag = "desktop-v" + version
const linux = "Launch-Options.AppImage"
const windows = "Launch-Options-setup.exe"
const files = {
  linux: {
    appimage: linux,
    deb: "Launch-Options.deb",
    rpm: "Launch-Options.rpm",
  },
  win32: { nsis: windows, msi: "Launch-Options.msi" },
}

function tauri(...args) {
  execFileSync(
    process.execPath,
    [join(root, "node_modules/@tauri-apps/cli/tauri.js"), ...args],
    {
      cwd: root,
      stdio: "inherit",
    },
  )
}

function publicKey() {
  const key = process.env.TAURI_SIGNING_PUBLIC_KEY?.trim()
  if (
    !key ||
    !Buffer.from(key, "base64")
      .toString()
      .startsWith("untrusted comment: minisign public key")
  )
    throw new Error("Provide TAURI_SIGNING_PUBLIC_KEY from the Tauri signer.")
  return key
}

function updaterConfig() {
  const updater = {
    pubkey: publicKey(),
    endpoints: [releases + "/desktop-updates/latest.json"],
    requireSignedVersion: true,
    windows: { installMode: "passive" },
  }
  return ["--config", JSON.stringify({ plugins: { updater } })]
}

function build() {
  const signedFiles = files[process.platform]
  if (!signedFiles || process.arch !== "x64")
    throw new Error("Use a Linux or Windows x64 runner.")
  if (
    unsigned &&
    (config.plugins?.updater ||
      config.bundle.createUpdaterArtifacts ||
      Object.keys(process.env).some((key) => key.startsWith("TAURI_SIGNING_")))
  )
    throw new Error(
      "Unsigned builds require no updater or signing configuration.",
    )
  const isWindows = process.platform === "win32"
  const target = `${version}-${isWindows ? "windows" : "linux"}-x64`
  const base = `launch-options-${target}`
  const unsignedFiles = isWindows
    ? {
        nsis: `launch-options-setup-${target}.exe`,
        msi: `launch-options-setup-${target}.msi`,
      }
    : { appimage: base + ".appimage", deb: base + ".deb", rpm: base + ".rpm" }
  const bundles = unsigned ? unsignedFiles : signedFiles
  // Never mix an unsigned upload with files left over from an earlier build.
  if (unsigned) mkdirSync(output)
  tauri(
    "build",
    "--ci",
    "--bundles",
    Object.keys(bundles).join(","),
    ...(unsigned ? [] : updaterConfig()),
    "--",
    "--locked",
  )
  if (!unsigned) mkdirSync(output, { recursive: true })
  for (const [bundle, file] of Object.entries(bundles)) {
    const dir = join(
      process.env.CARGO_TARGET_DIR || join(native, "target"),
      "release",
      "bundle",
      bundle,
    )
    const suffix = bundle === "nsis" ? "-setup.exe" : "." + bundle
    const matches = readdirSync(dir).filter((name) =>
      name.toLowerCase().endsWith(suffix),
    )
    if (matches.length !== 1)
      throw new Error("Expected one installer in " + dir)
    const installer = join(dir, matches[0])
    const stat = lstatSync(installer)
    if (!stat.isFile() || !stat.size)
      throw new Error("Expected a nonempty installer at " + installer)
    copyFileSync(installer, join(output, file))
  }
  if (unsigned) {
    checksums(Object.values(bundles))
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `archive=${base}-unsigned\n`)
  }
}

function sign() {
  if (
    !process.env.TAURI_SIGNING_PRIVATE_KEY ||
    !process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD
  )
    throw new Error("Missing protected desktop signing credentials.")
  tauri(
    "signer",
    "sign",
    "--app-version",
    version,
    join(output, process.platform === "win32" ? windows : linux),
  )
}

function manifest() {
  const platforms = {}
  for (const [target, file] of [
    ["linux-x86_64", linux],
    ["windows-x86_64", windows],
  ]) {
    const signature = readFileSync(join(output, file + ".sig"), "utf8").trim()
    if (!signature) throw new Error("Missing signature for " + file)
    platforms[target] = { url: releases + "/" + tag + "/" + file, signature }
  }
  writeFileSync(
    join(output, "latest.json"),
    JSON.stringify({ version, platforms }, null, 2) + "\n",
  )
  checksums([
    linux,
    windows,
    linux + ".sig",
    windows + ".sig",
    files.linux.deb,
    files.linux.rpm,
    files.win32.msi,
    "latest.json",
  ])
}

function checksums(names) {
  const sums = names.sort().map(
    (name) =>
      createHash("sha256")
        .update(readFileSync(join(output, name)))
        .digest("hex") +
      "  " +
      name,
  )
  const filename = unsigned ? "sha256sums" : "SHA256SUMS"
  writeFileSync(join(output, filename), sums.join("\n") + "\n")
}

const cargoVersion = readFileSync(join(native, "Cargo.toml"), "utf8").match(
  /^version = "([^"]+)"$/m,
)?.[1]
if (
  !/^\d+\.\d+\.\d+$/.test(version) ||
  version !== cargoVersion ||
  version !== JSON.parse(readFileSync(join(root, "package.json"))).version
)
  throw new Error(
    "Expected matching desktop package, Cargo and Tauri versions.",
  )
if (!unsigned && process.env.GITHUB_REF_NAME !== tag)
  throw new Error("Expected matching desktop release tag " + tag)
switch (action) {
  case "unsigned":
  case "build":
    build()
    break
  case "sign":
    sign()
    break
  case "manifest":
    manifest()
    break
  default:
    throw new Error("Choose unsigned, build, sign or manifest.")
}
