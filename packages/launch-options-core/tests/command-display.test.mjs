import assert from "node:assert/strict"
import test from "node:test"
import { parseCommandDisplay } from "launch-options-core/utils"

const rows = (source) =>
  parseCommandDisplay(source).map(({ kind, text }) => [kind, text])

test("keeps recipe assignments and nested wrappers in launch order", () => {
  assert.deepEqual(
    rows(
      'MANGOHUD_CONFIG="fps, cpu_temp" EMPTY= env OptiScaler_V-Sync_X="1" gamemoderun gamescope -W 1280 -f -- mangohud %command% -novid +fps_max 60',
    ),
    [
      ["env", 'MANGOHUD_CONFIG="fps, cpu_temp"'],
      ["env", "EMPTY="],
      ["command", "env"],
      ["env", 'OptiScaler_V-Sync_X="1"'],
      ["command", "gamemoderun"],
      ["command", "gamescope"],
      ["argument", "-W"],
      ["argument", "1280"],
      ["argument", "-f"],
      ["separator", "--"],
      ["command", "mangohud"],
      ["command", "%command%"],
      ["argument", "-novid"],
      ["argument", "+fps_max"],
      ["argument", "60"],
    ],
  )
})

test("keeps Windows paths, escaped spaces, empty arguments and literal quotes", () => {
  const command = String.raw`"C:\My Tools\Wrapper.exe" %command% -dir "C:\App Data" C:\Games\App \\server\share a\ b --name="Say \"hi\"" "" ''`
  assert.deepEqual(rows(command), [
    ["command", '"C:\\My Tools\\Wrapper.exe"'],
    ["command", "%command%"],
    ["argument", "-dir"],
    ["argument", '"C:\\App Data"'],
    ["argument", "C:\\Games\\App"],
    ["argument", "\\\\server\\share"],
    ["argument", "a\\ b"],
    ["argument", '--name="Say \\"hi\\""'],
    ["argument", '""'],
    ["argument", "''"],
  ])
})

test("keeps Windows tokens intact and labels Python script arguments before the game", () => {
  const tokens = [
    "MODE=one;two",
    "C:\\Users\\O'Brien\\.dlo\\python\\python.exe",
    "-IB",
    "C:\\Users\\O'Brien\\.dlor\\run.py",
    "example",
    "install",
    "--",
    "%command%",
  ]
  const parsed = parseCommandDisplay(tokens)
  assert.deepEqual(
    parsed.map(({ text }) => text),
    tokens,
  )
  assert.deepEqual(
    parsed.map(({ kind }) => kind),
    [
      "env",
      "command",
      "argument",
      "argument",
      "argument",
      "argument",
      "separator",
      "command",
    ],
  )
})

test("treats plain game flags and a suffix after -- as arguments", () => {
  assert.deepEqual(rows("  +exec\tauto.cfg -v -- mangohud A=1  "), [
    ["argument", "+exec"],
    ["argument", "auto.cfg"],
    ["argument", "-v"],
    ["separator", "--"],
    ["argument", "mangohud"],
    ["argument", "A=1"],
  ])
  assert.deepEqual(rows("  \t "), [])
})

test("recognizes chains without splitting quoted scripts or escaped operators", () => {
  assert.deepEqual(
    rows(
      `bash ~/scripts/prepare.sh handheld&&A=1 bash -c 'X=1; exec "$@"' -- %command% "&&" '--' a\\|b||echo failed;notify | tee log`,
    ),
    [
      ["command", "bash"],
      ["argument", "~/scripts/prepare.sh"],
      ["argument", "handheld"],
      ["operator", "&&"],
      ["env", "A=1"],
      ["command", "bash"],
      ["argument", "-c"],
      ["argument", `'X=1; exec "$@"'`],
      ["separator", "--"],
      ["command", "%command%"],
      ["argument", '"&&"'],
      ["argument", "'--'"],
      ["argument", "a\\|b"],
      ["operator", "||"],
      ["command", "echo"],
      ["argument", "failed"],
      ["operator", ";"],
      ["command", "notify"],
      ["operator", "|"],
      ["command", "tee"],
      ["argument", "log"],
    ],
  )
})

test("keeps ambiguous prefixes, duplicate assignments and unfinished text intact", () => {
  assert.deepEqual(rows('A=1 A=2 outer inner %command% -x "foo && bar  '), [
    ["env", "A=1"],
    ["env", "A=2"],
    ["command", "outer"],
    ["text", "inner"],
    ["command", "%command%"],
    ["argument", "-x"],
    ["text", '"foo && bar  '],
  ])
  assert.deepEqual(rows("test\\"), [["text", "test\\"]])
})
