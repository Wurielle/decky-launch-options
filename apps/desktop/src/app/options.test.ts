import { expect, test } from "vitest"
import { normalizeSettings } from "launch-options-core/utils"
import { launchOptionFactory, profileFactory } from "launch-options-core/shared"
import { steamCommand } from "./options"
import { optionCounts } from "./desktop-core"

test("library counts and draft commands agree on Off, blank choices and inherited defaults", () => {
  const key = "dlo.desktop.steam.91"
  const settings = normalizeSettings({
    launchOptions: [
      launchOptionFactory({ id: "off", off: " -off ", on: " " }),
      launchOptionFactory({
        id: "global",
        enableGlobally: true,
        on: " -global ",
      }),
      launchOptionFactory({
        id: "blank",
        on: " ",
        valueId: "mode",
        fallbackValue: true,
      }),
      launchOptionFactory({
        id: "fast",
        valueId: "mode",
        group: "Video",
        on: "-fast",
        off: "-never",
      }),
    ],
    profiles: {
      2: profileFactory({
        state: { off: true, global: false, fast: true },
        originalLaunchOptions: "  ",
      }),
    },
  })
  const app = {
    name: "Game",
    installDir: "Game",
    libraryPath: "/games",
    sizeOnDisk: 0,
    lastPlayed: 0,
    isRedist: false,
  }
  const apps = [
    { ...app, appId: 1, launchOptions: "" },
    { ...app, appId: 2, launchOptions: "-fast" },
  ]
  localStorage.setItem(key, JSON.stringify(settings))
  try {
    expect(steamCommand(settings, "1")).toBe("-off -global")
    expect(steamCommand(settings, "2")).toBe("-fast")
    expect([...optionCounts(91, apps).values()]).toEqual([2, 1])
    settings.profiles["2"].state.fast = false
    expect(steamCommand(settings, "2")).toBe("  ")
    expect(optionCounts(91, apps).get(2)).toBe(1)
  } finally {
    localStorage.removeItem(key)
  }
})

test("hidden commands stay out of active counts and direct Windows shortcut arguments", () => {
  const settings = normalizeSettings({
    launchOptions: [
      launchOptionFactory({ id: "off", off: "LEAK=off %command% -off" }),
      launchOptionFactory({ id: "on", on: "-global", enableGlobally: true }),
      launchOptionFactory({ id: "old", valueId: "mode", on: "-old" }),
      launchOptionFactory({
        id: "new",
        valueId: "mode",
        on: "-new",
        fallbackValue: true,
      }),
    ],
    hiddenLaunchOptions: ["option:off", "option:on", "value:mode"],
    profiles: {
      2147483648: profileFactory({
        state: { old: true },
        originalLaunchOptions: "-kept",
      }),
    },
  })
  expect(steamCommand(settings, "2147483648", true)).toBe("-kept")
  expect(steamCommand(settings, "1")).toBe("")
  const key = "dlo.desktop.steam.91"
  localStorage.setItem(key, JSON.stringify(settings))
  try {
    expect(
      optionCounts(91, [
        {
          appId: 1,
          name: "Game",
          launchOptions: "",
          installDir: "",
          libraryPath: "",
          sizeOnDisk: 0,
          lastPlayed: 0,
          isRedist: false,
        },
      ]).get(1),
    ).toBe(0)
  } finally {
    localStorage.removeItem(key)
  }
})

test("keeps untouched original commands byte-for-byte", () => {
  const originalLaunchOptions = '  env LANG=C %command% -title "Hello World" '
  const settings = normalizeSettings({
    profiles: { 1: profileFactory({ originalLaunchOptions }) },
  })
  expect(steamCommand(settings, "1")).toBe(originalLaunchOptions)
})

test.each([
  ['%command%  "%command%"\t%command%', ""],
  ['%command% -before "%command%" -after %command%', "-before -after"],
  [
    String.raw`-data "C:\Game Data\資料" %command% "" "A \"B\"" "%command%" -- "two  words"`,
    String.raw`-data "C:\Game Data\資料" "" "A \"B\"" -- "two  words"`,
  ],
  [
    'prefix%command% %command% "a %command% b" --x="%command%" %command%.txt',
    'prefix%command% "a %command% b" --x="%command%" %command%.txt',
  ],
  ['  "a %command% b"  -old  ', '  "a %command% b"  -old  '],
])(
  "only Windows shortcut compositions strip standalone markers in %j",
  (originalLaunchOptions, expected) => {
    const shortcut = "3123456789"
    const data = normalizeSettings({
      profiles: {
        [shortcut]: profileFactory({ originalLaunchOptions }),
        7: profileFactory({ originalLaunchOptions }),
      },
    })
    expect(steamCommand(data, shortcut, true)).toBe(expected)
    expect(steamCommand(data, shortcut)).toBe(originalLaunchOptions)
    expect(steamCommand(data, "7", true)).toBe(originalLaunchOptions)
    expect(data.profiles[shortcut].originalLaunchOptions).toBe(
      originalLaunchOptions,
    )
  },
)

test("strips generated shortcut markers after ordering wrappers, overrides and arguments", () => {
  const id = "3123456789"
  const data = normalizeSettings({
    profiles: {
      [id]: profileFactory({
        originalLaunchOptions: '%command% -old -- "%command%" tail',
      }),
    },
    launchOptions: [
      launchOptionFactory({
        enableGlobally: true,
        on: 'wrapper %command% -new "%command%"',
      }),
    ],
  })
  expect(steamCommand(data, id, true)).toBe("wrapper -old -new -- tail")
  data.profiles[id].overrideCommandEnabled = true
  data.profiles[id].overrideCommand =
    '"C:\\Games Beta\\日本語.exe" %command% -override'
  expect(steamCommand(data, id, true)).toBe(
    'wrapper "C:\\Games Beta\\日本語.exe" -override -old -new -- tail',
  )
})

test("uses active options, priorities, variable merge rules and dropdown selection", () => {
  const settings = normalizeSettings({
    profiles: {
      1: profileFactory({
        originalLaunchOptions:
          'MANGOHUD_CONFIG=fps %command% -title "Hello World"',
        state: { a: true, b: true },
      }),
    },
    launchOptions: [
      launchOptionFactory({ id: "a", on: "-a" }),
      launchOptionFactory({
        id: "b",
        on: "MANGOHUD_CONFIG=cpu mangohud %command% -b",
        valueId: "hud",
        priority: 10,
      }),
      launchOptionFactory({ id: "c", on: "-c", off: "-off", valueId: "hud" }),
      launchOptionFactory({ id: "d", off: "-d" }),
    ],
  })
  expect(steamCommand(settings, "1")).toBe(
    'MANGOHUD_CONFIG=fps,cpu mangohud %command% -title "Hello World" -b -a -d',
  )
})
test("keeps wrapper priority, quoted paths and shared separator ordering", () => {
  const settings = normalizeSettings({
    profiles: {
      1: profileFactory({
        originalLaunchOptions: 'setup && %command% -dir "C:\\App Data" -- 1',
      }),
    },
    launchOptions: [
      launchOptionFactory({
        name: "High",
        enableGlobally: true,
        on: "MODE=high outer %command% -a -- 2",
        priority: 1,
      }),
      launchOptionFactory({
        name: "Low",
        enableGlobally: true,
        on: "MODE=low inner %command% -b",
        priority: -1,
      }),
    ],
  })
  expect(steamCommand(settings, "1")).toBe(
    'setup && MODE=high outer inner %command% -dir "C:\\App Data" -a -b -- 1 2',
  )
})

test("preview follows the runner's last trimmed merge rule and permits an empty delimiter", () => {
  const settings = normalizeSettings({
    launchOptions: [
      launchOptionFactory({
        id: "first",
        enableGlobally: true,
        on: "LIB=first",
        priority: 10,
      }),
      launchOptionFactory({
        id: "second",
        enableGlobally: true,
        on: "LIB=second",
        priority: -5,
      }),
    ],
    profiles: {
      1: profileFactory({ originalLaunchOptions: "LIB=base %command%" }),
    },
    environmentVariableMerges: [
      { id: "a", name: "LIB", delimiter: ":" },
      { id: "b", name: "  LIB ", delimiter: ";" },
    ],
  })
  expect(steamCommand(settings, "1")).toBe("LIB=base;second;first %command%")
  settings.environmentVariableMerges[1].delimiter = ""
  expect(steamCommand(settings, "1")).toBe("LIB=basesecondfirst %command%")
  settings.environmentVariableMerges = []
  expect(steamCommand(settings, "1")).toBe("LIB=first %command%")
})

test("uses a nonblank enabled override in place of %command%, preserving wrappers and shortcut arguments", () => {
  const profile = profileFactory({
    originalLaunchOptions: "SETUP=1 mangohud %command% -old",
    overrideCommandEnabled: true,
    overrideCommand: "  '/games/Game Beta' --test  ",
  })
  const data = normalizeSettings({ profiles: { 1: { ...profile } } })
  expect(steamCommand(data, "1")).toBe(
    "SETUP=1 mangohud '/games/Game Beta' --test -old",
  )
  data.profiles[1].overrideCommandEnabled = false
  expect(steamCommand(data, "1")).toBe(profile.originalLaunchOptions)
  data.profiles[1].overrideCommandEnabled = true
  data.profiles[1].overrideCommand = "  "
  expect(steamCommand(data, "1")).toBe(profile.originalLaunchOptions)
  data.profiles[3123456789] = profileFactory({
    ...profile,
    originalLaunchOptions: "run org.example.Game -- @@u @@",
  })
  data.launchOptions.push(
    launchOptionFactory({ on: "env %command% -hud", enableGlobally: true }),
  )
  expect(steamCommand(data, "3123456789")).toBe(
    "env '/games/Game Beta' --test run org.example.Game -hud -- @@u @@",
  )
})
