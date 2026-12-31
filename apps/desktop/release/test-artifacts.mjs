import { strict as assert } from "node:assert"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { checkVersion } from "./version.mjs"

function fixture(t) {
  const repo = mkdtempSync(join(tmpdir(), "desktop-release-"))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const root = join(repo, "apps/desktop")
  mkdirSync(root, { recursive: true })
  const output = join(root, "dist-release")
  for (const dir of ["src-tauri", "release", "dist-release"])
    mkdirSync(join(root, dir))
  for (const file of [
    "../../package.json",
    "src-tauri/Cargo.toml",
    "src-tauri/Cargo.lock",
    "src-tauri/tauri.conf.json",
    "package.json",
    "release/artifacts.mjs",
    "release/version.mjs",
  ]) {
    copyFileSync(join(import.meta.dirname, "..", file), join(root, file))
  }
  const node = (args, env = {}) =>
    spawnSync(process.execPath, args, {
      cwd: root,
      encoding: "utf8",
      env: {
        SystemRoot: process.env.SystemRoot,
        PATH: process.env.PATH,
        ...env,
      },
    })
  const run = (action, ref = tag, env = {}) =>
    node(["release/artifacts.mjs", action], { GITHUB_REF_NAME: ref, ...env })
  const cli = (...args) => node(["release/version.mjs", ...args])
  // Keep the signed-tag fixtures stable even on an alpha, beta or rc checkout.
  const version = "1.19.0"
  const tag = "desktop-v" + version
  const synced = cli("sync", version)
  assert.equal(synced.status, 0, synced.stderr)
  return { root, output, version, tag, run, cli }
}

test("the checked-in desktop version matches the plugin", () => {
  checkVersion()
})

test("sync changes only app versions and check validates the exact release tag", (t) => {
  const { root, cli, version } = fixture(t)
  const lock = join(root, "src-tauri/Cargo.lock")
  const original =
    readFileSync(lock, "utf8") +
    `\n[[package]]\nname = "unrelated"\nversion = "${version}"\n`
  writeFileSync(lock, original)
  for (const next of [
    "1.20.0-alpha.1",
    "1.20.0-beta.2",
    "1.20.0-rc.3",
    "1.20.0",
  ]) {
    const result = cli("sync", next)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(cli("check", "v" + next).stdout.trim(), next)
    assert.equal(cli("check").stdout.trim(), next)
    assert.equal(
      readFileSync(lock, "utf8"),
      original.replace(
        /(name = "launch-options"\r?\nversion = )"[^"]+"/,
        `$1"${next}"`,
      ),
    )
  }
  assert.notEqual(cli("check", "1.20.0").status, 0)
  assert.notEqual(cli("check", "v1.20.1").status, 0)
  utimesSync(lock, 1, 1)
  assert.equal(cli("sync", "1.20.0").status, 0)
  assert.equal(statSync(lock).mtimeMs, 1000)
})

test("invalid inputs and ambiguous Cargo packages fail before writing", (t) => {
  const { root, cli, version } = fixture(t)
  for (const invalid of [
    "",
    "v1.2.3",
    "1.2",
    "01.2.3",
    "1.2.3-rc",
    "1.2.3-alpha.01",
    "1.2.3-beta.1+build",
    "1.2.3-other.1",
    "1.2.3\n",
    "256.0.0",
    "1.256.0",
    "1.2.65536",
  ]) {
    assert.notEqual(cli("sync", invalid).status, 0, invalid)
  }
  assert.equal(cli("check").stdout.trim(), version)
  const lock = join(root, "src-tauri/Cargo.lock")
  writeFileSync(
    lock,
    readFileSync(lock, "utf8") +
      '\n[[package]]\nname = "launch-options"\nversion = "1.0.0"\n',
  )
  assert.notEqual(cli("sync", "3.2.1").status, 0)
  assert.equal(
    JSON.parse(readFileSync(join(root, "../../package.json"))).version,
    version,
  )
})

test("unsigned builds reject drift in every manifest and the app lock entry", (t) => {
  const { root, run, version } = fixture(t)
  for (const file of [
    "../../package.json",
    "package.json",
    "src-tauri/tauri.conf.json",
    "src-tauri/Cargo.toml",
    "src-tauri/Cargo.lock",
  ]) {
    const path = join(root, file)
    const text = readFileSync(path, "utf8")
    writeFileSync(path, text.replaceAll(`"${version}"`, '"0.0.0"'))
    assert.match(run("unsigned", "dev").stderr, /matching desktop/, file)
    writeFileSync(path, text)
  }
  assert.match(
    run("unsigned", "v9.9.9", { GITHUB_REF_TYPE: "tag" }).stderr,
    /Expected release tag/,
  )
})

test("signed desktop tags update only standalone packages", (t) => {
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
  const f = fixture(t)
  const { root } = f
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
  return { ...f, target, bundles }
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
  const { root, run, bundles, cli } = buildFixture(t)
  assert.equal(cli("sync", "2.13.4").status, 0)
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

test("prerelease tags retain SemVer outside native installer metadata", (t) => {
  const { root, run, cli, target } = buildFixture(t)
  const version = "1.20.0-rc.3"
  assert.equal(cli("sync", version).status, 0)
  assert.match(
    run("build", "desktop-v" + version).stderr,
    /matching desktop release tag/,
  )
  if (process.platform === "linux") {
    const dir = join(root, "fixture")
    mkdirSync(join(dir, "DEBIAN"), { recursive: true })
    writeFileSync(
      join(dir, "DEBIAN/control"),
      [
        "Package: launch-options",
        "Version: " + version,
        "Architecture: amd64",
        "Maintainer: Test <test@example.com>",
        "Depends: bash",
        "Description: Launch Options fixture",
        "",
      ].join("\n"),
    )
    mkdirSync(join(dir, "usr/bin"), { recursive: true })
    writeFileSync(join(dir, "usr/bin/app"), version, { mode: 0o755 })
    symlinkSync("app", join(dir, "usr/bin/alias"))
    execFileSync("dpkg-deb", [
      "--build",
      "--root-owner-group",
      dir,
      join(target, "deb/test.deb"),
    ])
  }
  const result = run("unsigned", "v" + version, { GITHUB_REF_TYPE: "tag" })
  assert.equal(result.status, 0, result.stderr)
  const output = join(root, "dist-unsigned")
  const args = JSON.parse(readFileSync(join(root, "args.json")))
  if (process.platform === "win32") {
    assert.deepEqual(JSON.parse(args[args.indexOf("--config") + 1]), {
      bundle: { windows: { wix: { version: "1.20.0" } } },
    })
    assert.deepEqual(readdirSync(output).sort(), [
      "launch-options-setup-1.20.0-rc.3-windows-x64.exe",
      "launch-options-setup-1.20.0-rc.3-windows-x64.msi",
      "sha256sums",
    ])
  } else {
    // The pinned Tauri bundler converts RPM versions to 1.20.0~rc.3 itself.
    assert.ok(!args.includes("--config"))
    const base = "launch-options-1.20.0-rc.3-linux-x64"
    const deb = join(output, base + ".deb")
    assert.equal(readFileSync(join(output, base + ".rpm"), "utf8"), ".rpm")
    assert.equal(
      readFileSync(join(output, base + ".appimage"), "utf8"),
      ".AppImage",
    )
    const unpacked = join(root, "unpacked")
    execFileSync("dpkg-deb", ["--raw-extract", deb, unpacked])
    assert.equal(
      readFileSync(join(unpacked, "DEBIAN/control"), "utf8"),
      readFileSync(join(root, "fixture/DEBIAN/control"), "utf8").replace(
        version,
        "1.20.0~rc.3",
      ),
    )
    execFileSync("dpkg", ["--compare-versions", "1.20.0~rc.3", "lt", "1.20.0"])
    const binary = join(unpacked, "usr/bin/app")
    assert.equal(readFileSync(binary, "utf8"), version)
    assert.equal(statSync(binary).mode & 0o777, 0o755)
    assert.equal(readlinkSync(join(unpacked, "usr/bin/alias")), "app")
    const hash = createHash("sha256").update(readFileSync(deb)).digest("hex")
    assert.ok(
      readFileSync(join(output, "sha256sums"), "utf8").includes(
        hash + "  " + base + ".deb\n",
      ),
    )
  }
})

test("unsigned builds reject signing and updater settings", (t) => {
  const { root, run } = fixture(t)
  assert.match(
    run("unsigned", "dev", { TAURI_SIGNING_PRIVATE_KEY: "fixture" }).stderr,
    /Unsigned builds/,
  )
  const config = join(root, "src-tauri/tauri.conf.json")
  const tauri = JSON.parse(readFileSync(config))
  writeFileSync(config, JSON.stringify({ ...tauri, plugins: { updater: {} } }))
  assert.match(run("unsigned", "dev").stderr, /Unsigned builds/)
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
