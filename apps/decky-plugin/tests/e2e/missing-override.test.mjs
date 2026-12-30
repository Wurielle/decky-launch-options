import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import test from "node:test"

// Intercept both execution attempts so neither target runs.
test("A missing override retries the original Steam executable with its complete arguments", (t) => {
  if (process.platform !== "linux") return t.skip("Requires the Linux launcher")
  const game = ["/fixture/game", "--level", "First Room"]
  const result = spawnSync(
    process.env.PYTHON || "python3",
    [
      "-IB",
      "-c",
      `
import json, os, runpy, sys, tempfile
from pathlib import Path
from unittest.mock import patch

if sys.platform != "linux":
    raise SystemExit("Requires Linux Python")

class ExecSucceeded(BaseException):
    """A successful exec replaces the process and never returns."""

launcher = Path("run.py").resolve()
sys.path.insert(0, str(launcher.parent))
sys.argv = [str(launcher), *json.load(sys.stdin)]
with tempfile.TemporaryDirectory() as home:
    os.environ.clear()
    os.environ.update(HOME=home, STEAM_COMPAT_APP_ID="400")
    root = Path(home) / ".dlo"
    root.mkdir()
    profile = {"overrideCommandEnabled": True, "overrideCommand": "/fixture/moved --other"}
    settings = {"profiles": {"400": profile}, "launchOptions": []}
    (root / "settings.json").write_text(json.dumps(settings), encoding="utf-8")
    with patch.object(os, "execvpe", side_effect=[FileNotFoundError(), ExecSucceeded()]) as launch:
        try:
            runpy.run_path(str(launcher), run_name="__main__")
        except ExecSucceeded:
            print(json.dumps([call.args[:2] for call in launch.call_args_list]))
`,
    ],
    {
      cwd: new URL("../../../../", import.meta.url),
      input: JSON.stringify(game),
      encoding: "utf8",
      timeout: 10000,
    },
  )
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr)
  const calls = JSON.parse(result.stdout)
  assert.deepEqual(calls[0], ["/fixture/moved", ["/fixture/moved", "--other"]])
  assert.deepEqual(
    calls.slice(1),
    [[game[0], game]],
    "After the override is missing, retry the Steam executable once with its original argv",
  )
})
