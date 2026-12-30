import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

test("desktop artifacts are versioned separately and update only standalone packages", (t) => {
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
  const run = (action, ref = tag) =>
    spawnSync(process.execPath, ["release/artifacts.mjs", action], {
      cwd: root,
      encoding: "utf8",
      env: { GITHUB_REF_NAME: ref, SystemRoot: process.env.SystemRoot },
    })
  assert.match(run("manifest", "v" + version).stderr, /matching desktop/)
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
