import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "desktop-release-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const output = join(root, "dist-release")
  for (const dir of ["src-tauri", "release", "dist-release"])
    mkdirSync(join(root, dir))
  for (const file of [
    "src-tauri/Cargo.toml",
    "src-tauri/tauri.conf.json",
    "package.json",
    "release/artifacts.mjs",
  ]) {
    copyFileSync(join(import.meta.dirname, "..", file), join(root, file))
  }
  const version = JSON.parse(readFileSync(join(root, "package.json"))).version
  const tag = "desktop-v" + version
  const run = (action, ref = tag, env = {}) =>
    spawnSync(process.execPath, ["release/artifacts.mjs", action], {
      cwd: root,
      encoding: "utf8",
      env: { GITHUB_REF_NAME: ref, SystemRoot: process.env.SystemRoot, ...env },
    })
  return { root, output, version, tag, run }
}

test("desktop artifacts are versioned separately and update only standalone packages", (t) => {
  const { output, version, tag, run } = fixture(t)
  assert.match(run("manifest", "v" + version).stderr, /matching desktop/)
  assert.match(run("build", "dev").stderr, /matching desktop/)
  assert.match(run("sign", "dev").stderr, /matching desktop/)
  assert.match(run("build").stderr, /TAURI_SIGNING_PUBLIC_KEY/)
  assert.match(run("sign").stderr, /credentials/)

  const linux = "Launch-Options.AppImage"
  const windows = "Launch-Options-setup.exe"
  const names = [
    linux,
    windows,
    "Launch-Options.deb",
    "Launch-Options.rpm",
    "Launch-Options.msi",
  ]
  for (const name of names) writeFileSync(join(output, name), name)
  assert.notEqual(run("manifest").status, 0)
  for (const name of [linux, windows])
    writeFileSync(join(output, name + ".sig"), "fixture " + name + "\n")
  const result = run("manifest")
  assert.equal(result.status, 0, result.stderr)
  const manifest = JSON.parse(readFileSync(join(output, "latest.json")))
  assert.equal(manifest.version, version)
  assert.deepEqual(Object.keys(manifest.platforms).sort(), [
    "linux-x86_64",
    "windows-x86_64",
  ])
  for (const [target, name] of [
    ["linux-x86_64", linux],
    ["windows-x86_64", windows],
  ]) {
    assert.deepEqual(manifest.platforms[target], {
      url:
        "https://github.com/Wurielle/decky-launch-options/releases/download/" +
        tag +
        "/" +
        name,
      signature: "fixture " + name,
    })
  }
  const sums = readFileSync(join(output, "SHA256SUMS"), "utf8")
    .trim()
    .split("\n")
  assert.equal(sums.length, 8)
  for (const entry of sums) {
    const [sum, name] = entry.split("  ")
    assert.equal(
      sum,
      createHash("sha256")
        .update(readFileSync(join(output, name)))
        .digest("hex"),
    )
  }
})

function unsignedFixture(t) {
  const { root, run } = fixture(t)
  const cli = join(root, "node_modules/@tauri-apps/cli")
  mkdirSync(cli, { recursive: true })
  writeFileSync(
    join(cli, "tauri.js"),
    'require("node:fs").writeFileSync("args.json", JSON.stringify(process.argv.slice(2)), { flag: "wx" })',
  )
  const bundles =
    process.platform === "win32"
      ? { nsis: "-setup.exe", msi: ".msi" }
      : { appimage: ".AppImage", deb: ".deb", rpm: ".rpm" }
  const target = join(root, "src-tauri/target/release/bundle")
  for (const [bundle, suffix] of Object.entries(bundles)) {
    const dir = join(target, bundle)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "test" + suffix), suffix)
    writeFileSync(join(dir, "test" + suffix + ".sig"), "unrelated")
  }
  return { root, run, target, bundles }
}

test("unsigned CI builds once without updater configuration and hashes only host installers", (t) => {
  const { root, run, bundles } = unsignedFixture(t)
  const result = run("unsigned", "123/merge")
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(readFileSync(join(root, "args.json"))), [
    "build",
    "--ci",
    "--bundles",
    Object.keys(bundles).join(","),
    "--",
    "--locked",
  ])
  const output = join(root, "dist-unsigned")
  const names = Object.values(bundles)
    .sort()
    .map((suffix) => "Launch-Options" + suffix)
  assert.deepEqual(readdirSync(output).sort(), [...names, "SHA256SUMS"])
  const sums = names.map((name) => {
    const suffix = name.slice("Launch-Options".length)
    assert.equal(readFileSync(join(output, name), "utf8"), suffix)
    return createHash("sha256").update(suffix).digest("hex") + "  " + name
  })
  assert.equal(
    readFileSync(join(output, "SHA256SUMS"), "utf8"),
    sums.join("\n") + "\n",
  )
  writeFileSync(join(output, "latest.json"), "stale")
  assert.match(run("unsigned", "dev").stderr, /EEXIST/)
})

test("unsigned builds reject signing settings and inconsistent versions", (t) => {
  const { root, run } = fixture(t)
  assert.match(
    run("unsigned", "dev", { TAURI_SIGNING_PRIVATE_KEY: "fixture" }).stderr,
    /Unsigned builds/,
  )
  const config = join(root, "src-tauri/tauri.conf.json")
  const tauri = JSON.parse(readFileSync(config))
  writeFileSync(config, JSON.stringify({ ...tauri, plugins: { updater: {} } }))
  assert.match(run("unsigned", "dev").stderr, /Unsigned builds/)
  writeFileSync(join(root, "package.json"), '{"version":"0.0.0"}')
  assert.match(run("unsigned", "dev").stderr, /matching desktop/)
})

for (const issue of ["missing", "duplicate", "empty"]) {
  test("unsigned builds reject " + issue + " installers", (t) => {
    const { run, target, bundles } = unsignedFixture(t)
    const [bundle, suffix] = Object.entries(bundles)[0]
    const dir = join(target, bundle)
    if (issue === "missing") rmSync(join(dir, "test" + suffix))
    if (issue === "duplicate")
      writeFileSync(join(dir, "extra" + suffix), suffix)
    if (issue === "empty") writeFileSync(join(dir, "test" + suffix), "")
    assert.match(run("unsigned", "dev").stderr, /Expected .*installer/)
  })
}
