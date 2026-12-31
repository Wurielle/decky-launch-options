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
  assert.ok(readdirSync(output).includes("SHA256SUMS"))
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

function buildFixture(t) {
  const { root, output, run, version } = fixture(t)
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
  return { root, output, run, version, target, bundles }
}

test("signed builds retain the original release asset names", (t) => {
  const { root, output, run, bundles } = buildFixture(t)
  const result = run("build", undefined, {
    TAURI_SIGNING_PUBLIC_KEY: Buffer.from(
      "untrusted comment: minisign public key fixture",
    ).toString("base64"),
  })
  assert.equal(result.status, 0, result.stderr)
  assert.ok(
    JSON.parse(readFileSync(join(root, "args.json"))).includes("--config"),
  )
  assert.deepEqual(
    readdirSync(output).sort(),
    Object.values(bundles)
      .map((suffix) => "Launch-Options" + suffix)
      .sort(),
  )
})

test("unsigned CI uses the validated desktop version for installers, checksums and archive", (t) => {
  const { root, run, bundles, version } = buildFixture(t)
  for (const file of [
    "package.json",
    "src-tauri/tauri.conf.json",
    "src-tauri/Cargo.toml",
  ]) {
    const path = join(root, file)
    writeFileSync(path, readFileSync(path, "utf8").replace(version, "2.13.4"))
  }
  const githubOutput = join(root, "github-output")
  const result = run("unsigned", "123/merge", { GITHUB_OUTPUT: githubOutput })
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
  const windows = process.platform === "win32"
  const expected = windows
    ? {
        "launch-options-setup-2.13.4-windows-x64.exe": "-setup.exe",
        "launch-options-setup-2.13.4-windows-x64.msi": ".msi",
      }
    : {
        "launch-options-2.13.4-linux-x64.appimage": ".AppImage",
        "launch-options-2.13.4-linux-x64.deb": ".deb",
        "launch-options-2.13.4-linux-x64.rpm": ".rpm",
      }
  assert.equal(
    readFileSync(githubOutput, "utf8"),
    windows
      ? "archive=launch-options-2.13.4-windows-x64-unsigned\n"
      : "archive=launch-options-2.13.4-linux-x64-unsigned\n",
  )
  const names = Object.keys(expected).sort()
  assert.deepEqual(readdirSync(output).sort(), [...names, "sha256sums"])
  const sums = names.map((name) => {
    const suffix = expected[name]
    assert.equal(readFileSync(join(output, name), "utf8"), suffix)
    return createHash("sha256").update(suffix).digest("hex") + "  " + name
  })
  assert.equal(
    readFileSync(join(output, "sha256sums"), "utf8"),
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
    const { run, target, bundles } = buildFixture(t)
    const [bundle, suffix] = Object.entries(bundles)[0]
    const dir = join(target, bundle)
    if (issue === "missing") rmSync(join(dir, "test" + suffix))
    if (issue === "duplicate")
      writeFileSync(join(dir, "extra" + suffix), suffix)
    if (issue === "empty") writeFileSync(join(dir, "test" + suffix), "")
    assert.match(run("unsigned", "dev").stderr, /Expected .*installer/)
  })
}
