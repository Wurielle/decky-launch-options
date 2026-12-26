import { expect, test } from "vitest"
import { normalizeSettings } from "launch-options-core/utils"
import { launchOptionFactory, profileFactory } from "launch-options-core/shared"
import { steamCommand } from "./options"

test("keeps untouched original commands byte-for-byte", () => {
  const originalLaunchOptions = '  env LANG=C %command% -title "Hello World" '
  const settings = normalizeSettings({
    profiles: { 1: profileFactory({ originalLaunchOptions }) },
  })
  expect(steamCommand(settings, "1")).toBe(originalLaunchOptions)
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
