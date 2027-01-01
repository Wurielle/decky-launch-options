"""Use the real backend installation path with a temporary Decky user home."""
import importlib.util
from pathlib import Path
import sys
from types import SimpleNamespace
from unittest.mock import patch
from contextlib import contextmanager

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("runner_plugin", ROOT / "main.py")
plugin = importlib.util.module_from_spec(spec)
with patch.dict(sys.modules, decky=SimpleNamespace(DECKY_USER_HOME="/unused", DECKY_PLUGIN_DIR=str(ROOT), logger=SimpleNamespace(info=lambda _message: None))):
    spec.loader.exec_module(plugin)


@contextmanager
def runner_home(home, package=ROOT):
    with patch.multiple(plugin, SETTINGS_FOLDER_PATH=str(home / ".dlo"),
                        SETTINGS_BACKUP_FOLDER_PATH=str(home / ".dlo.backup"),
                        PLUGIN_DIR=package):
        yield


def install_runner(home, package=ROOT):
    with runner_home(home, package):
        plugin.Plugin()._install_runner()
