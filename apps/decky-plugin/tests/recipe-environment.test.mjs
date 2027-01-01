import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { detectRecipePlatform } from "../src/utils/recipe-environment.ts"

afterEach(() => {
  delete globalThis.SteamClient
})

test("Steam OS types take priority over browser platform and hardware", async (t) => {
  t.mock.getter(globalThis, "navigator", () => ({ platform: "Linux x86_64" }))
  for (const [ids, expected] of [
    [[0, 16, 20], "windows"],
    [[-203, -184, -182], "linux"],
    [[-600, -500, -204, -181, -102, -71, -1, 21, 0.5, "0"], undefined],
  ]) {
    for (const id of ids) {
      globalThis.SteamClient = {
        System: {
          GetOSType: async () => id,
          IsDeckFactoryImage: async () => true,
        },
      }
      assert.equal(await detectRecipePlatform(), expected, String(id))
    }
  }
})

test("missing and failed Steam calls fall back to Steam CEF platform", async (t) => {
  const nav = { platform: "Win32" }
  t.mock.getter(globalThis, "navigator", () => nav)
  assert.equal(await detectRecipePlatform(), "windows")
  globalThis.SteamClient = {
    System: {
      GetOSType: async () => {
        throw new Error("Unavailable")
      },
    },
  }
  nav.userAgentData = { platform: "Linux" }
  assert.equal(await detectRecipePlatform(), "linux")
  nav.platform = "Linux x86_64"
  nav.userAgentData.platform = "Windows"
  assert.equal(await detectRecipePlatform(), "windows")
  nav.userAgentData.platform = "Android"
  assert.equal(await detectRecipePlatform(), undefined)
  delete nav.userAgentData
  for (const platform of ["MacIntel", "iPhone", "Unknown", ""]) {
    nav.platform = platform
    assert.equal(await detectRecipePlatform(), undefined)
  }
})

test("a hung Steam call cannot hold up Decky startup", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  t.mock.getter(globalThis, "navigator", () => ({ platform: "Linux x86_64" }))
  globalThis.SteamClient = {
    System: { GetOSType: () => new Promise(() => {}) },
  }
  const result = detectRecipePlatform()
  t.mock.timers.tick(500)
  assert.equal(await result, "linux")
})

test("a missing Steam API and restricted browser leave the OS unknown", async (t) => {
  t.mock.getter(globalThis, "navigator", () => {
    throw new Error("Unavailable")
  })
  assert.equal(await detectRecipePlatform(), undefined)
})
