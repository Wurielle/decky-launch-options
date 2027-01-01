import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import test from "node:test"

const workflow = (name) =>
  readFileSync(
    new URL(`../.github/workflows/${name}.yml`, import.meta.url),
    "utf8",
  ).replaceAll("\r\n", "\n")
const release = workflow("release")
const desktop = workflow("desktop")
const publish = release
  .split("\n  publish-desktop:\n")[1]
  .split("\n  release-with-store:")[0]
const script = publish.split("          script: |\n")[1]
const AsyncFunction = (async () => {}).constructor
const upload = new AsyncFunction(
  "github",
  "context",
  "process",
  "require",
  script,
)
const hash = (data) => createHash("sha256").update(data).digest("hex")

test("only the tag workflow can publish the two tested, same-run archives", () => {
  assert.match(
    release,
    /node apps\/desktop\/release\/version.mjs check "\$GITHUB_REF_NAME"/,
  )
  assert.match(
    release,
    /if: needs.release.outputs.version != ''\s+permissions:\s+contents: read\s+uses: .\/.github\/workflows\/desktop.yml/,
  )
  assert.match(desktop, /workflow_call:/)
  assert.doesNotMatch(desktop, /contents: write|secrets\.|pull_request_target/)
  assert.match(publish, /needs: \[release, deploy, desktop\]/)
  assert.doesNotMatch(
    publish,
    /checkout@|pattern:|run-id:|merge-multiple:|always\(\)/,
  )
  for (const os of ["linux", "windows"]) {
    assert.ok(
      publish.includes(
        "name: launch-options-${{ needs.release.outputs.version }}-" +
          os +
          "-x64-unsigned-${{ github.sha }}\n          path: " +
          os,
      ),
    )
  }
})

// Execute the actual github-script step with in-memory artifacts and release API.
function fixture(version = "1.20.0") {
  const tag = "v" + version
  const context = {
    ref: "refs/tags/" + tag,
    sha: "abc",
    repo: { owner: "test", repo: "fixture" },
  }
  const env = { VERSION: version, RELEASE_ID: "42" }
  const files = new Map()
  const names = [
    `launch-options-${version}-linux-x64.appimage`,
    `launch-options-${version}-linux-x64.deb`,
    `launch-options-${version}-linux-x64.rpm`,
    `launch-options-setup-${version}-windows-x64.exe`,
    `launch-options-setup-${version}-windows-x64.msi`,
  ]
  for (const os of ["linux", "windows"]) {
    let sums = ""
    for (const name of names.filter((file) => file.includes("-" + os + "-"))) {
      const data = Buffer.from("fixture " + name)
      files.set(os + "/" + name, data)
      sums += hash(data) + "  " + name + "\n"
    }
    files.set(os + "/sha256sums", sums)
  }
  const fs = {
    readFileSync: (path) => files.get(path),
    readdirSync: (path) =>
      [...files.keys()]
        .filter((name) => name.startsWith(path + "/"))
        .map(() => ({ isFile: () => true })),
  }
  const assets = [
    { name: "decky-launch-options.zip", state: "uploaded", size: 12 },
  ]
  const uploads = new Map()
  const repos = {
    async getCommit({ ref }) {
      assert.equal(ref, "tags/" + tag)
      return { data: { sha: "abc" } }
    },
    async getReleaseByTag() {
      return { data: { id: 42, tag_name: tag, assets } }
    },
    async uploadReleaseAsset({ release_id, name, data }) {
      assert.equal(release_id, 42)
      assert.ok(!assets.some((asset) => asset.name === name))
      const asset = { name, state: "uploaded", digest: "sha256:" + hash(data) }
      uploads.set(name, data)
      assets.push(asset)
      return { data: asset }
    },
  }
  const run = () =>
    upload({ rest: { repos } }, context, { env }, (id) =>
      id === "node:fs" ? fs : createRequire(import.meta.url)(id),
    )
  return { run, files, names, context, env, assets, uploads, repos }
}

for (const version of [
  "1.19.0",
  "1.20.0-alpha.1",
  "1.20.0-beta.2",
  "1.20.0-rc.3",
]) {
  test(
    "publishes exactly five installers and matching checksums for " + version,
    async () => {
      const { run, names, uploads } = fixture(version)
      await run()
      await run()
      assert.deepEqual([...uploads.keys()], [...names, "sha256sums"])
      assert.equal(
        uploads.get("sha256sums").toString(),
        names
          .map((name) => hash(uploads.get(name)) + "  " + name + "\n")
          .join(""),
      )
    },
  )
}

test("invalid inputs and conflicting assets fail before the first upload", async () => {
  for (const change of [
    ({ files }) => files.delete("windows/sha256sums"),
    ({ files }) => files.set("linux/latest.json", "{}"),
    ({ files, names }) =>
      files.set("windows/" + names[4], Buffer.from("corrupt")),
    ({ files }) => files.set("linux/sha256sums", "bad  ../../file\n"),
    ({ context }) => (context.sha = "moved"),
    ({ env }) => (env.RELEASE_ID = "replaced"),
    ({ assets }) => assets.pop(),
    ({ assets }) =>
      assets.push({ name: "sha256sums", state: "uploaded", digest: "wrong" }),
  ]) {
    const f = fixture()
    change(f)
    await assert.rejects(f.run())
    assert.equal(f.uploads.size, 0)
  }
})

test("a failed upload leaves the plugin intact and retries only missing files", async () => {
  const { repos, run, assets, uploads } = fixture()
  const upload = repos.uploadReleaseAsset
  repos.uploadReleaseAsset = (options) => {
    if (uploads.size === 3) throw new Error("interrupted")
    return upload(options)
  }
  await assert.rejects(run(), /interrupted/)
  assert.equal(assets[0].name, "decky-launch-options.zip")
  assert.ok(!uploads.has("sha256sums"))
  repos.uploadReleaseAsset = upload
  await run()
  assert.equal(uploads.size, 6)
})
