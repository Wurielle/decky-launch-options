"""Run with python.exe -IB tests/test_windows_dlor.py on Windows."""
from concurrent.futures import ThreadPoolExecutor
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock


DEFAULTS = Path(__file__).absolute().parents[1] / "defaults"
PIN = "a1" * 20
HELPER = b"""import os, sys
from pathlib import Path
assert sys.flags.isolated and sys.flags.dont_write_bytecode
assert Path(sys.executable).samefile(os.environ["EXPECTED_PYTHON"])
assert len(sys.argv) == 2 and sys.argv[0].endswith(".py")
print("Running helper")
print("Second line", file=sys.stderr)
print("SEEN=" + sys.argv[1])
print("SNAPSHOT=" + sys.argv[0])
os.environ["TEST_ENV"] = "changed"
sys.exit(19)
"""


def load_launcher(script):
    spec = importlib.util.spec_from_file_location("dlor", script)
    launcher = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(launcher)
    return launcher


def concurrent_launch(script, game, marker):
    launcher = load_launcher(script)

    def once(path, log):
        Path(marker).touch(exist_ok=False)
        launcher.time.sleep(0.25)
        return HELPER

    launcher.download = once
    return launcher.main(["sample", "setup", PIN, "--", sys.executable, "-IB", game])


@unittest.skipUnless(sys.platform == "win32", "Windows launcher")
class WindowsRecipes(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix="DLOR & !test! 雪 ")
        self.addCleanup(scratch.cleanup)
        self.home = Path(scratch.name)
        self.root = self.home / ".dlor"
        self.root.mkdir()
        self.script = self.root / "run.py"
        shutil.copyfile(DEFAULTS / "dlor-run.py", self.script)
        (self.root / "run.cmd").write_text((DEFAULTS / "dlor-run.cmd").read_text(), newline="\r\n")
        self.launcher = load_launcher(self.script)
        self.logs = self.root / "logs/run"
        self.commands = self.root / "cache/commands"
        self.game = self.home / "sample game.py"
        self.game.write_text(
            "import json, os, sys\n"
            "from pathlib import Path\n"
            "Path(__file__).with_suffix('.json').write_text(json.dumps("
            "[os.environ['TEST_ENV'], *sys.argv[1:]]))\n"
            "sys.exit(37)\n"
        )
        self.enterContext(mock.patch.dict(os.environ, USERPROFILE=str(self.home), TEST_ENV="original",
                                          EXPECTED_PYTHON=sys.executable))
        for name in ("DLOR_REPOSITORY", "STEAM_COMPAT_INSTALL_PATH"):
            os.environ.pop(name, None)
        self.errors = self.enterContext(contextlib.redirect_stderr(io.StringIO()))
        self.connection = self.enterContext(mock.patch.object(
            self.launcher.http.client, "HTTPSConnection", side_effect=AssertionError("unexpected network")
        ))

    def launch(self, *args):
        extra = ["", 'embedded"quote', "--", "a & b", "%PATH%", "!test!", "^", "日本語", "a b\\"]
        command = [*args, "--", sys.executable, "-IB", str(self.game), *extra]
        self.assertEqual(self.launcher.main(command), 37)
        output = self.game.with_suffix(".json")
        self.assertEqual(json.loads(output.read_text()), ["original", *extra])
        output.unlink()

    def log(self):
        return max(self.logs.glob("*.log")).read_text(encoding="utf-8")

    def test_batch_entry_uses_bundled_python_and_preserves_game_status(self):
        # A local copy of the embeddable distribution, or the interpreter
        # and adjacent DLLs for a developer installation.
        bundle = self.home / ".dlo/python"
        bundle.mkdir(parents=True)
        source = Path(sys.executable).parent
        for pattern in ("python.exe", "*.dll", "python*.zip", "python*._pth", "*.pyd"):
            for path in source.glob(pattern):
                shutil.copyfile(path, bundle / path.name)
        if archives := list(bundle.glob("python*.zip")):
            archives[0].with_suffix("._pth").write_text(f"{archives[0].name}\n.\n..\n")
        else:
            (bundle / "python._pth").write_text(
                "\n".join([str(Path(sys.base_prefix) / name) for name in ("Lib", "DLLs")]),
                encoding="utf-8",
            )
        cmd = Path(os.environ["SystemRoot"]) / "System32/cmd.exe"
        # Invalid name cannot trigger a request in the unmocked child.
        result = subprocess.run(
            f'"{cmd}" /d /v:off /s /c ""{self.root / "run.cmd"}" x bad.cmd -- '
            f'"{sys.executable}" -IB "{self.game}" "a & b" "!test!" """',
            executable=cmd, cwd=self.home, capture_output=True, timeout=15,
        )
        self.assertEqual(result.returncode, 37, result.stderr)
        self.assertIn(b"Invalid recipe", result.stderr)
        self.assertEqual(json.loads(self.game.with_suffix(".json").read_text()), ["original", "a & b", "!test!", ""])

    def test_usage_and_invalid_inputs(self):
        for args in ([], ["x", "y", "--"], ["x", "y", PIN, "--"], ["x", "y", PIN, "game.exe"]):
            self.assertEqual(self.launcher.main(args), 2)
        self.assertIn("Usage:", self.errors.getvalue())
        self.assertFalse(self.logs.exists())
        for args in (("../recipe", "x"), ("x", "setup.py"), ("x", "setup.cmd"), ("x", "setup.ps1"),
                     ("x", "-bad"), ("x", "y", ""), ("x", "y", PIN.upper()),
                     ("x", "y", "ab"), ("x", "y", PIN + "\n")):
            self.launch(*args)
            self.assertIn("Error: Invalid", self.log())
            self.assertIn("exit status 2", self.log())
        for value in ("", "user", "owner/../bad", "https://other.invalid", "./project"):
            os.environ["DLOR_REPOSITORY"] = value
            self.launch("sample", "setup", PIN)
            self.assertIn("Invalid repository", self.log())
        self.connection.assert_not_called()
        self.assertEqual(len(list(self.logs.glob("*.log"))), 10)

    def test_success_and_stacked_install_folder(self):
        prefix = [sys.executable, "-IB", str(self.script), "recipe", "setup"]
        game = [*prefix, PIN, "--", *prefix, "--", str(self.home / "other/game.exe")]
        self.assertEqual(self.launcher.install_folder(game), str(self.home / "other"))
        with (mock.patch.object(self.launcher, "download", return_value=b"pass\n"),
              mock.patch.object(subprocess, "call", wraps=subprocess.call) as spawn):
            self.launch("sample", "setup")
        helper, game = spawn.call_args_list
        argv, = helper.args
        self.assertIsInstance(argv, list)
        self.assertEqual(argv[:2], [sys.executable, "-IB"])
        self.assertEqual(Path(argv[-2]).parent, self.root)
        self.assertEqual(argv[-1], str(Path(sys.executable).parent))
        self.assertFalse(helper.kwargs.get("shell"))
        self.assertEqual(game.args[0][:3], [sys.executable, "-IB", str(self.game)])
        self.assertIn("exit status 0", self.log())
        self.assertNotIn("failed", self.errors.getvalue())

    def test_dev_always_fresh_and_install_path_literal(self):
        os.environ["STEAM_COMPAT_INSTALL_PATH"] = str(self.home / "%PATH% & !test! café") + "\\"
        with mock.patch.object(self.launcher, "download", side_effect=[HELPER, OSError("offline")]) as fetch:
            self.launch("my-recipe", "setup-1")
            self.assertEqual(fetch.call_args.args[0],
                             "/Wurielle/decky-launch-options-recipes/refs/heads/dev/recipes/my-recipe/scripts/setup-1.py")
            self.assertIn("SEEN=" + os.environ["STEAM_COMPAT_INSTALL_PATH"], self.log())
            self.assertIn("Second line", self.log())
            self.assertIn("exit status 19", self.log())
            self.launch("my-recipe", "setup-1")
            self.assertIn("offline", self.log())
            self.assertNotIn("Running helper", self.log())
            self.assertFalse(self.commands.exists())
        os.environ["STEAM_COMPAT_INSTALL_PATH"] = 'x" & echo unsafe'
        with mock.patch.object(self.launcher, "download", return_value=HELPER):
            self.launch("sample", "setup")
            self.assertIn("Invalid install folder", self.log())

    def test_pins_verify_before_use_and_separate_forks(self):
        with mock.patch.object(self.launcher, "download", return_value=HELPER) as fetch:
            self.launch("sample", "setup", PIN)
            self.assertIn("SEEN=" + str(Path(sys.executable).parent), self.log())
            self.launch("sample", "setup", PIN)
            self.assertIn("Using verified cached command", self.log())
            self.assertIn("Running helper", self.log())
            fetch.assert_called_once()
            cached, = self.commands.glob("*/command.py")
            self.assertEqual(cached.read_bytes(), HELPER)
            self.assertEqual(cached.with_name("sha256").read_text().strip(), hashlib.sha256(HELPER).hexdigest())
            cached.write_bytes(b"print('UNVERIFIED')")
            fetch.side_effect = OSError("offline")
            self.launch("sample", "setup", PIN)
            self.assertNotIn("UNVERIFIED", self.log())
            self.assertIn("offline", self.log())
            fetch.side_effect = None
            self.launch("sample", "setup", PIN)
            self.assertIn("Running helper", self.log())
            cached.with_name("sha256").write_text("0" * 64)
            self.launch("sample", "setup", PIN)
            self.assertEqual(fetch.call_count, 4)
            os.environ["DLOR_REPOSITORY"] = "Example/Fork.test"
            self.launch("sample", "setup", PIN)
            self.assertEqual(fetch.call_args.args[0], f"/Example/Fork.test/{PIN}/recipes/sample/scripts/setup.py")
            self.assertEqual(len(list(self.commands.glob("*/command.py"))), 2)

    def test_no_batch_fallback_or_publication_of_invalid_python(self):
        prefix = f"/{self.launcher.REPOSITORY}/{PIN}/recipes/sample/scripts/setup"
        old = self.commands / hashlib.sha256((prefix + ".cmd").encode()).hexdigest()
        old.mkdir(parents=True)
        batch = b"@echo OLD BATCH\r\n"
        (old / "command.cmd").write_bytes(batch)
        (old / "sha256").write_text(hashlib.sha256(batch).hexdigest() + "\n", newline="\n")

        self.connection.side_effect = None
        connection = self.connection.return_value
        invalid = b"print('never')\nreturn 1"
        response = connection.getresponse.return_value.__enter__.return_value
        response.status, response.length = 200, len(invalid)
        response.read1.side_effect = [invalid, b""]
        self.launch("sample", "setup", PIN)
        connection.request.assert_called_once_with("GET", prefix + ".py")
        self.assertIn("Invalid or empty recipe script", self.log())
        self.assertNotIn("OLD BATCH", self.log())
        self.assertEqual(list(self.commands.glob("*/command.py")), [])
        self.assertEqual(list(self.commands.glob("*/sha256")), [old / "sha256"])

        # A matching checksum cannot make an invalid Python cache entry usable.
        new = self.commands / hashlib.sha256((prefix + ".py").encode()).hexdigest()
        (new / "command.py").write_bytes(invalid)
        (new / "sha256").write_text(hashlib.sha256(invalid).hexdigest() + "\n", newline="\n")
        response.length = len(HELPER)
        response.read1.side_effect = [HELPER, b""]
        self.launch("sample", "setup", PIN)
        self.assertIn("Running helper", self.log())
        self.assertEqual((new / "command.py").read_bytes(), HELPER)
        self.assertEqual((old / "command.cmd").read_bytes(), batch)

    def test_redirects_and_incomplete_downloads(self):
        path = "/project/repo/dev/recipes/sample/scripts/setup.py"
        host = self.launcher.HOST

        def response(status=200, location=None, content=HELPER, size=None):
            item = mock.MagicMock(status=status, length=len(content) if size is None else size)
            item.__enter__.return_value = item
            item.getheader.return_value = location
            item.read1.side_effect = [content, b""]
            return item

        self.connection.side_effect = None
        connection = self.connection.return_value
        for location in (f"http://{host}{path}", f"//other.invalid{path}", "file:///local", "/other.py", ""):
            connection.getresponse.side_effect = [response(302, location)]
            with self.assertRaises(ValueError):
                self.launcher.download(path, None)
        connection.getresponse.side_effect = [response(307, path + "?raw=1"), response()]
        self.assertEqual(self.launcher.download(path, None), HELPER)
        connection.request.assert_called_with("GET", path + "?raw=1")
        for call in self.connection.call_args_list:
            self.assertEqual(call.args, ("raw.githubusercontent.com",))
        for invalid in (response(206), response(404), response(content=b""), response(content=b"  "),
                        response(content=b"binary\0"), response(content=b"<html>"), response(content=b"if:\n"),
                        response(content=b"@echo off\r\n"), response(content=b"# coding: invalid\n"),
                        response(content=b"x" * (self.launcher.MAX_BYTES + 1))):
            connection.getresponse.side_effect = [invalid]
            with self.assertRaises(ValueError):
                self.launcher.download(path, None)
        connection.getresponse.side_effect = [response(size=999), response(503), response()]
        with mock.patch.object(self.launcher.time, "sleep") as sleep:
            self.assertEqual(self.launcher.download(path, None), HELPER)
            self.assertEqual(sleep.call_count, 2)
        connection.getresponse.side_effect = OSError("offline")
        with mock.patch.object(self.launcher.time, "sleep") as sleep:
            self.launch("sample", "setup", PIN)
            self.assertEqual(sleep.call_count, 3)
            self.assertIn("offline", self.log())
            self.assertEqual(list(self.commands.glob("*/command.py")), [])

    def test_reject_junctions_and_hardlinks(self):
        import _winapi

        outside = self.home / "outside"
        outside.mkdir()
        redirected = self.home / "redirected"
        _winapi.CreateJunction(str(outside), str(redirected))
        with mock.patch.object(self.launcher, "ROOT", redirected):
            self.launch("sample", "setup", PIN)
            self.assertFalse(any(outside.iterdir()))
        for name in ("logs", "cache"):
            _winapi.CreateJunction(str(outside), str(self.root / name))
        self.launch("sample", "setup", PIN)
        self.assertEqual(list(outside.iterdir()), [])
        self.assertIn("Unsafe recipe path", self.errors.getvalue())
        self.connection.assert_not_called()
        for name in ("logs", "cache"):
            (self.root / name).rmdir()
        with mock.patch.object(self.launcher, "download", return_value=HELPER) as fetch:
            self.launch("sample", "setup", PIN)
            command, = self.commands.glob("*/command.py")
            lock, = self.commands.glob("*.lock")
            for file in (command, command.with_name("sha256"), lock):
                link = outside / "linked"
                link.hardlink_to(file)
                self.launch("sample", "setup", PIN)
                self.assertIn("Unsafe recipe path", self.log())
                self.assertNotIn("Running helper", self.log())
                link.unlink()
            entry = command.parent
            entry.rename(outside / "entry")
            _winapi.CreateJunction(str(outside / "entry"), str(entry))
            self.launch("sample", "setup", PIN)
            self.assertIn("Unsafe recipe path", self.log())
            self.assertNotIn("Running helper", self.log())
            fetch.assert_called_once()

    def test_concurrent_processes_fetch_once_and_execute_private_copies(self):
        def run(index):
            game = self.home / f"game-{index}.py"
            shutil.copyfile(self.game, game)
            result = subprocess.run(
                [sys.executable, "-IB", __file__, "worker", self.script, game, self.home / "downloaded"],
                cwd=self.home, capture_output=True, timeout=20,
            )
            self.assertEqual(result.returncode, 37, result.stderr)

        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(run, range(4)))
        logs = [file.read_text(encoding="utf-8") for file in self.logs.glob("*.log")]
        self.assertEqual(len(logs), 4)
        self.assertEqual(sum("Using verified" in log for log in logs), 3)
        snapshots = set()
        for log in logs:
            self.assertIn("exit status 19", log)
            snapshots.update(line for line in log.splitlines() if line.startswith("SNAPSHOT="))
        self.assertEqual(len(snapshots), 4)
        self.assertEqual(list(self.root.glob("*.py")), [self.script])


if __name__ == "__main__":
    if sys.argv[1:2] == ["worker"]:
        sys.exit(concurrent_launch(*sys.argv[2:]))
    unittest.main()
