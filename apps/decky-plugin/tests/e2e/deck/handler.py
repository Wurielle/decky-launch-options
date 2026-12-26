"""One Decky call per process so every read has to survive a cold start."""

import asyncio
import json
import logging
from pathlib import Path
import sys
from types import SimpleNamespace

plugin = Path(sys.argv[1]).resolve()
home = Path.cwd()
if not home.name.startswith("dlo-advanced-") or home != Path.home() or home.parent != Path("/tmp"):
    raise RuntimeError("Expected a disposable home")
sys.path.insert(0, str(plugin))
sys.modules["decky"] = SimpleNamespace(
    DECKY_PLUGIN_DIR=str(plugin), DECKY_USER_HOME=str(home), logger=logging.getLogger()
)
import main

root = home / ".dlo"
if Path(main.BACKUPS_PATH) != root / "backups" or Path(main.SETTINGS_PATH) != root / "settings.json":
    raise RuntimeError("Refusing to use a live library")

method, args = json.load(sys.stdin)
allowed = {
    "prepare", "get_info", "get_settings", "set_settings", "has_shell_script",
    "backup_original_launch_options", "get_original_launch_options_backups",
    "delete_original_launch_options_backup", "delete_original_launch_options_backups",
}
if method not in allowed:
    raise ValueError(method)
if "backup" in method and str(args[0]) not in {"400", "367520"}:
    raise ValueError("Unexpected game")
if method == "delete_original_launch_options_backup" and Path(args[1]).name != args[1]:
    raise ValueError("Unexpected backup name")

print(json.dumps(asyncio.run(getattr(main.Plugin(), method)(*args))))
