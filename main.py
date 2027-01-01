import asyncio
import contextlib
from copy import deepcopy
from datetime import datetime
import json
import os
import shutil
import stat
import struct
import sys
import threading
import uuid
from pathlib import Path

PLUGIN_DIR = Path(__file__).resolve().parent
if str(PLUGIN_DIR) not in sys.path:
    sys.path.insert(0, str(PLUGIN_DIR))

# The decky plugin module is located at decky-loader/plugin
# For easy intellisense checkout the decky-loader code repo
# and add the `decky-loader/plugin/imports` path to `python.analysis.extraPaths` in `.vscode/settings.json`
import decky
from py_modules import vdf
import run as storage
import runner_install

DECKY_USER_HOME = getattr(decky, "DECKY_USER_HOME", str(Path.home()))
SETTINGS_FOLDER_NAME = '.dlo'
SETTINGS_FOLDER_PATH = os.path.join(DECKY_USER_HOME, SETTINGS_FOLDER_NAME)
SETTINGS_BACKUP_FOLDER_PATH = f"{SETTINGS_FOLDER_PATH}.backup"
SETTINGS_PATH = f"{os.path.join(SETTINGS_FOLDER_PATH, 'settings.json')}"
DEBUG_LOG_PATH = f"{os.path.join(SETTINGS_FOLDER_PATH, 'debug.log')}"
BACKUPS_PATH = f"{os.path.join(SETTINGS_FOLDER_PATH, 'backups')}"
JSON_FILE_LOCK = threading.RLock()

PY_LAUNCHER_PATH = os.path.join(SETTINGS_FOLDER_PATH, "run.py")

SH_COMMAND_NAME = "run"
SHORT_SH_COMMAND_PATH = os.path.join('~', SETTINGS_FOLDER_NAME, SH_COMMAND_NAME)
FULL_SH_COMMAND_PATH = os.path.join(SETTINGS_FOLDER_PATH, SH_COMMAND_NAME)
COMMAND = f"{SHORT_SH_COMMAND_PATH} %command%"

info = {
    "DECKY_USER_HOME": DECKY_USER_HOME,
    "SETTINGS_FOLDER_NAME": SETTINGS_FOLDER_NAME,
    "SETTINGS_FOLDER_PATH": SETTINGS_FOLDER_PATH,
    "SETTINGS_BACKUP_FOLDER_PATH": SETTINGS_BACKUP_FOLDER_PATH,
    "SETTINGS_PATH": SETTINGS_PATH,
    "SH_COMMAND_NAME": SH_COMMAND_NAME,
    "SHORT_SH_COMMAND_PATH": SHORT_SH_COMMAND_PATH,
    "FULL_SH_COMMAND_PATH": FULL_SH_COMMAND_PATH,
    "COMMAND": COMMAND,
    "DEBUG_LOG_PATH": DEBUG_LOG_PATH,
    "BACKUPS_PATH": BACKUPS_PATH,
}


def log(str):
    decky.logger.info(f"------- DLO: {str}")


MAX_LOG_BYTES = 1024 * 1024


def _logs_directory():
    return Path(decky.DECKY_USER_HOME) / ".dlor" / "logs"


def _read_log_file(path):
    root = _logs_directory().resolve()
    selected = Path(path).resolve()
    if not selected.is_relative_to(root) or selected.suffix.lower() != ".log":
        raise ValueError("Choose a .log file inside ~/.dlor/logs.")
    if not selected.is_file():
        raise FileNotFoundError("This log no longer exists or is not a regular file.")

    with selected.open("rb") as stream:
        size = stream.seek(0, os.SEEK_END)
        stream.seek(max(0, size - MAX_LOG_BYTES))
        content = stream.read(MAX_LOG_BYTES).decode("utf-8", errors="replace")
    return {
        "path": str(selected.relative_to(root)),
        "content": content,
        "truncated": size > MAX_LOG_BYTES,
    }


class Plugin:
    async def get_logs_directory(self):
        directory = _logs_directory()
        await asyncio.to_thread(directory.mkdir, parents=True, exist_ok=True)
        return str(directory)

    async def read_log_file(self, path: str):
        return await asyncio.to_thread(_read_log_file, path)

    def _restore_settings_folder_backup(self):
        folder_path = Path(SETTINGS_FOLDER_PATH)
        backup_folder_path = Path(SETTINGS_BACKUP_FOLDER_PATH)

        if folder_path.exists() or not backup_folder_path.is_dir():
            return

        with runner_install.directory(backup_folder_path):
            shutil.copytree(backup_folder_path, folder_path, symlinks=True)

    def _backup_settings_folder(self):
        folder = Path(SETTINGS_FOLDER_PATH)
        backup = Path(SETTINGS_BACKUP_FOLDER_PATH)
        if not folder.is_dir():
            return

        with runner_install.library_lock(folder):
            previous = backup.with_name(f"{backup.name}.previous-{uuid.uuid4().hex}")
            staging = backup.with_name(f"{backup.name}.tmp-{uuid.uuid4().hex}")
            if backup.is_symlink() or (backup.exists() and not backup.is_dir()):
                raise RuntimeError(f"Expected a backup directory: {backup}")
            # Never follow user links, remove an existing backup or change
            # the active launcher when the plugin is uninstalled.
            shutil.copytree(folder, staging, symlinks=True)
            if backup.exists():
                backup.rename(previous)
            try:
                staging.rename(backup)
            except OSError:
                if previous.exists() and not backup.exists():
                    previous.rename(backup)
                raise

    def _install_runner(self):
        self._restore_settings_folder_backup()
        folder = Path(SETTINGS_FOLDER_PATH)
        with runner_install.library_lock(folder) as info:
            runner_install.install(folder.parent, runner_install.packaged_files(PLUGIN_DIR),
                                   (info.st_dev, info.st_ino))

    async def prepare(self):
        await asyncio.to_thread(self._install_runner)
        await self.backup_existing_original_launch_options()

    def _identity(self, expected=None, *, need_path=False, check_loaded=True):
        home = Path(SETTINGS_PATH).parent.parent
        user, root = storage.linux_account(home, need_path=need_path)
        if ((expected is not None and (not storage.valid_account(expected) or user != expected))
                or (check_loaded and getattr(self, "_account", user) != user)):
            raise RuntimeError("The active account changed. Refresh before editing.")
        return user, root

    def _steam_config(self, name, expected=None):
        user, root = self._identity(expected, need_path=True)
        for part in ("userdata", str(user), "config"):
            root = root / part
            storage.checked_path(root, directory=True)
        path = root / name
        if not storage.checked_path(path):
            raise FileNotFoundError(f"{name} not found at: {path}")
        return path

    async def get_steam_path(self) -> Path:
        return self._identity(need_path=True)[1]

    async def get_localconfig_vdf_path(self) -> Path:
        return self._steam_config("localconfig.vdf")

    async def get_shortcuts_vdf_paths(self, expected_account=None):
        return [self._steam_config("shortcuts.vdf", expected_account)]

    def _to_uint32(self, value):
        return int(value) & 0xFFFFFFFF

    def _to_int32(self, value):
        value = self._to_uint32(value)
        if value >= 0x80000000:
            return value - 0x100000000
        return value

    def _steam_shortcut_appids_match(self, expected_appid, actual_appid):
        try:
            expected = int(expected_appid)
            actual = int(actual_appid)
        except (TypeError, ValueError):
            return False

        return (
            expected == actual
            or self._to_uint32(expected) == self._to_uint32(actual)
            or self._to_int32(expected) == self._to_int32(actual)
        )

    def _get_shortcut_launch_options_from_path(self, appid, shortcuts_path):
        shortcuts_vdf = vdf.binary_loads(shortcuts_path.read_bytes())
        shortcuts = shortcuts_vdf.get("shortcuts")
        if not isinstance(shortcuts, dict):
            return None

        for shortcut in shortcuts.values():
            if not isinstance(shortcut, dict):
                continue

            if self._steam_shortcut_appids_match(appid, shortcut.get("appid")):
                return shortcut.get("LaunchOptions", "")

        return None

    def _get_shortcut_launch_options(self, appid, shortcuts_vdf_paths):
        for shortcuts_path in shortcuts_vdf_paths:
            try:
                launch_options = self._get_shortcut_launch_options_from_path(
                    appid,
                    shortcuts_path,
                )
            except (
                OSError,
                IOError,
                SyntaxError,
                TypeError,
                ValueError,
                struct.error,
            ) as e:
                log(
                    "Failed to read shortcut launch options from "
                    f"{shortcuts_path}: {e}"
                )
                continue

            if launch_options is not None:
                return launch_options

        return None

    async def get_shortcut_launch_options(self, appid, expected_account=None):
        try:
            paths = await self.get_shortcuts_vdf_paths(expected_account)
            return await asyncio.to_thread(self._get_shortcut_launch_options, appid, paths)
        except (OSError, IOError, TypeError) as e:
            log(f"Failed to get shortcut launch options for {appid}: {e}")
            return None

    async def debug_logs(self):
        log("------------ Debug logs")
        log('You can debug the python process with:')
        log('journalctl -u plugin_loader -f')
        log('')
        log('Info:')
        log(info)
        log('')
        log("Debug logs ------------")
        pass

    def _sync_json_directory(self, directory):
        fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)

    def _preserve_corrupt_json(self, path, contents, mode):
        backup_path = path.with_name(f"{path.name}.corrupt-{uuid.uuid4().hex}")
        # Exclusive creation prevents a collision from replacing another backup.
        with backup_path.open('xb') as backup:
            try:
                os.fchmod(backup.fileno(), mode)
                backup.write(contents)
                backup.flush()
                os.fsync(backup.fileno())
            except BaseException:
                with contextlib.suppress(OSError):
                    backup_path.unlink()
                raise
        self._sync_json_directory(path.parent)
        log(f"Unreadable {path} copied to {backup_path}")

    def _atomic_write(self, path, data, *, legacy=False, verify=None):
        meta = storage.checked_path(path)
        temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
        stream = temporary.open('xb') if isinstance(data, bytes) else temporary.open('x', encoding='utf-8')
        try:
            with stream:
                if meta is not None or not legacy:
                    os.fchmod(stream.fileno(), stat.S_IMODE(meta.st_mode) if meta else 0o600)
                if isinstance(data, bytes):
                    stream.write(data)
                else:
                    json.dump(data, stream, indent=4, allow_nan=False)
                stream.flush()
                os.fsync(stream.fileno())
            if legacy:
                self._read_legacy(path)
            if verify:
                verify()
            os.replace(temporary, path)
            self._sync_json_directory(path.parent)
        finally:
            temporary.unlink(missing_ok=True)

    def _read_legacy(self, path):
        # Keep recovery for old, completely unscoped installations only.
        if (storage.checked_path(path.parent / "stores", directory=True)
                or storage.checked_path(path.parent / storage.PENDING)):
            raise ValueError(storage.ACCOUNT_ERROR)
        contents = storage.read_bytes(path)
        if contents is None:
            return None
        try:
            data = storage.decode_settings(contents)
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._preserve_corrupt_json(path, contents, stat.S_IMODE(path.stat().st_mode))
            return None
        storage.validate_settings(data)
        return data

    def _ensure_directory(self, root, path):
        for part in path.relative_to(root).parts:
            root = root / part
            if not storage.checked_path(root, directory=True):
                root.mkdir(mode=0o700)
                self._sync_json_directory(root.parent)

    def _project(self, root, pending):
        user = pending["accountId"]
        folder = storage.account_path(root, user)
        self._ensure_directory(root, folder)
        storage.checked_path(folder / "settings.json")
        # A first migration commits ownership of the old history together
        # with the profiles. If interrupted, another account can finish it.
        if storage.unversioned_root(root):
            self._history_root(root, user, False, action="claim")
        self._atomic_write(folder / "settings.json", pending["account"])
        self._atomic_write(root / "settings.json", pending["global"])
        (root / storage.PENDING).unlink()
        self._sync_json_directory(root)

    def _recover(self, root):
        pending = storage.pending_settings(root)
        if pending:
            self._project(root, pending)

    def _check_snapshot(self, settings):
        if hasattr(self, "_revision") and self._revision != settings:
            raise RuntimeError("The launch options library changed. Refresh before editing.")

    def _write_json(self, file_path, data, expected_account=None):
        path = Path(file_path)
        root = path.parent
        with JSON_FILE_LOCK, runner_install.library_lock(root) as lock:
            user, _ = self._identity(expected_account)
            storage.validate_settings(data)
            if user is None:
                if hasattr(self, "_revision"):
                    self._check_snapshot(self._read_legacy(path))
                self._account = user
                self._atomic_write(path, data, legacy=True, verify=self._identity)
                if hasattr(self, "_revision"):
                    self._revision = deepcopy(data)
                return

            self._recover(root)
            previous, scoped = storage.read_library(root, user)
            self._check_snapshot(previous)
            self._commit(root, lock, user, previous, scoped, data)

    def _commit(self, root, lock, user, previous, scoped, data, *, require_projection=False):
        if "profiles" not in data or "launchOptions" not in data:
            raise ValueError("Invalid launch options library.")
        # Retain unknown global keys omitted by older frontend adapters.
        catalog = {**(previous or {}), **data, "_dloVersion": 2}
        account = {"profiles": catalog.pop("profiles")}
        storage.validate_settings(catalog, catalog=True)
        pending = {"store": "steam", "accountId": user, "global": catalog, "account": account}
        self._history_root(root, user, scoped, action="preflight")
        if not scoped and storage.checked_path(root / "run"):
            runner_install.install(root.parent, runner_install.packaged_files(PLUGIN_DIR),
                                   (lock.st_dev, lock.st_ino))
        self._ensure_directory(root, storage.account_path(root, user))
        if not scoped and previous is not None:
            rollback = root / "settings.legacy.json"
            existing = storage.read_bytes(rollback)
            old = storage.read_bytes(root / "settings.json")
            if existing is None:
                self._atomic_write(rollback, old)
            elif existing != old:
                raise RuntimeError("An existing rollback copy conflicts with the launch options library.")
        if storage.read_library(root, user) != (previous, scoped):
            raise RuntimeError("The launch options library changed. Refresh before editing.")
        # Verify after staging and syncing, immediately before publication.
        # Replay of an already committed save always uses its recorded owner.
        self._atomic_write(root / storage.PENDING, pending, verify=lambda: self._identity(user))
        # Publishing the journal commits both files. Ordinary saves can
        # defer projection. A history mutation needs the actual directory.
        self._revision = deepcopy({**catalog, **account})
        del self._revision["_dloVersion"]
        self._account = user
        try:
            self._project(root, pending)
        except OSError as error:
            if require_projection:
                raise
            log(f"Settings saved. Projection will retry on the next write: {error}")

    async def has_shell_script(self):
        return await asyncio.to_thread(
            runner_install.ready, Path(SETTINGS_FOLDER_PATH).parent,
            runner_install.packaged_files(PLUGIN_DIR),
        )

    async def get_debug_log(self):
        path = Path(DEBUG_LOG_PATH)
        if not path.exists():
            return None
        try:
            return await asyncio.to_thread(path.read_text)
        except (OSError, IOError):
            return None

    async def get_info(self):
        try:
            user, _ = await asyncio.to_thread(self._identity, check_loaded=False)
        except (OSError, ValueError):
            user = None
        return {**info, "ACTIVE_USER": user}

    async def set_settings(self, data, expected_account=None):
        return await asyncio.to_thread(self._write_json, SETTINGS_PATH, data, expected_account)

    def _load_settings(self, expected_account=None):
        path = Path(SETTINGS_PATH)
        with JSON_FILE_LOCK:
            user, _ = self._identity(expected_account, check_loaded=False)
            if not storage.checked_path(path.parent, directory=True):
                result = None
            elif user is None:
                result = self._read_legacy(path)
            else:
                with runner_install.library_lock(path.parent):
                    result, _ = storage.read_library(path.parent, user)
            self._account = user
            self._revision = deepcopy(result)
            return result

    async def get_settings(self, expected_account=None):
        return await asyncio.to_thread(self._load_settings, expected_account)

    def _history_root(self, root, user, scoped, *, action):
        legacy = root / "backups"
        if user is None:
            storage.checked_path(legacy, directory=True)
            return legacy
        folder = storage.account_path(root, user)
        target = folder / "backups"
        exists = storage.checked_path(target, directory=True)
        if scoped or not storage.checked_path(legacy, directory=True):
            return target
        if exists and any(target.iterdir()):
            if any(legacy.iterdir()):
                raise RuntimeError("Both legacy and account backup folders contain data. "
                                   "Check the folders before saving.")
            return target
        if action == "list":
            # An empty destination will be replaced by the legacy tree.
            return legacy
        if action == "claim":
            self._ensure_directory(root, folder)
            legacy.rename(target)
            self._sync_json_directory(folder)
            self._sync_json_directory(root)
        return target

    def _get_backup_folder_path(self, root, appid):
        appid = str(appid)
        if not appid.isascii() or not appid.isdigit():
            raise ValueError(f"Invalid Steam app id: {appid}")
        folder = root / appid
        storage.checked_path(folder, directory=True)
        return folder

    def _is_dlo_launch_options_command(self, command):
        return (
            COMMAND in command
            or SHORT_SH_COMMAND_PATH in command
            or FULL_SH_COMMAND_PATH in command
        )

    def _write_backup(self, path, command, *, verify=None):
        # Publish only a complete file. A timestamp collision or concurrent
        # restoration must never overwrite an existing backup.
        temporary = path.with_name(f".{uuid.uuid4().hex}.tmp")
        stream = temporary.open("xb")
        try:
            with stream:
                os.fchmod(stream.fileno(), 0o600)
                stream.write(command.encode("utf-8"))
                stream.flush()
                os.fsync(stream.fileno())
            if verify:
                verify()
            os.link(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)

    def _backup_original_launch_options(self, root, appid, command, user):
        if not command.strip():
            return
        folder = self._get_backup_folder_path(root, appid)
        self._ensure_directory(Path(SETTINGS_PATH).parent, folder)
        timestamp = datetime.now().astimezone().isoformat(timespec='microseconds')
        self._write_backup(folder / f"{timestamp}.txt", command, verify=lambda: self._identity(user))

    def _get_original_launch_options_backups(self, root, appid):
        folder = self._get_backup_folder_path(root, appid)
        # glob() and exists() can hide permission errors. Only a missing
        # directory is equivalent to an empty history.
        try:
            entries = list(folder.iterdir())
        except FileNotFoundError:
            return []
        backups = []
        for path in entries:
            if path.suffix != ".txt":
                continue
            try:
                timestamp = datetime.fromisoformat(path.stem)
            except ValueError:
                continue
            contents = storage.read_bytes(path)
            if contents is None:
                raise OSError("Backup changed while reading.")
            backups.append({
                "id": path.name,
                "date": timestamp.isoformat(),
                "command": contents.decode("utf-8"),
            })
        backups.sort(key=lambda backup: backup["date"], reverse=True)
        return backups

    def _delete_original_launch_options_backups(self, root, appid, rows, backup_id):
        folder = self._get_backup_folder_path(root, appid)
        # Keep the original bytes and filenames available if an unlink
        # fails partway through.
        removed = []
        try:
            for row in rows:
                if backup_id is None or row["id"] == backup_id:
                    self._identity()
                    (folder / row["id"]).unlink()
                    removed.append(row)
        except (OSError, RuntimeError, ValueError) as error:
            failed = 0
            for row in removed:
                try:
                    self._write_backup(folder / row["id"], row["command"])
                except OSError:
                    failed += 1
            if failed:
                raise RuntimeError(
                    f"Deletion was incomplete. Could not restore {failed} backup(s). "
                    "Reload to check the remaining backups."
                ) from error
            raise

    def _history_operation(self, action, expected=None, appid=None, value=None):
        path = Path(SETTINGS_PATH)
        root = path.parent
        if action != "seed" and (not str(appid).isascii() or not str(appid).isdigit()):
            raise ValueError(f"Invalid Steam app id: {appid}")
        try:
            if action == "list" and not storage.checked_path(root, directory=True):
                self._identity(expected)
                return []
            with JSON_FILE_LOCK, runner_install.library_lock(root) as lock:
                user, _ = self._identity(expected)
                if user is None:
                    if action == "seed":
                        return
                    settings, scoped = self._read_legacy(path), False
                else:
                    if action in ("save", "delete"):
                        self._recover(root)
                    settings, scoped = storage.read_library(root, user)
                if action == "seed":
                    # Preparing Decky must not claim or project legacy data.
                    if scoped and not storage.pending_settings(root):
                        history = self._history_root(root, user, True, action="claim")
                        self._seed_history(history, settings, user)
                    return
                # Older clients may open a history dialog before loading
                # settings. Bind subsequent deletion to that same account.
                self._account = user
                if action == "list":
                    pending = storage.pending_settings(root)
                    if pending and pending["accountId"] == user and storage.unversioned_root(root):
                        scoped = False
                    history = self._history_root(root, user, scoped, action="list")
                else:
                    self._check_snapshot(settings)
                    if user and not scoped and settings is not None:
                        self._commit(root, lock, user, settings, False, settings, require_projection=True)
                        scoped = True
                    self._identity(user)
                    history = self._history_root(root, user, scoped, action="claim")
                rows = self._get_original_launch_options_backups(history, appid)
                if action == "list":
                    return rows
                if action == "delete":
                    return self._delete_original_launch_options_backups(history, appid, rows, value)
                self._seed_history(history, settings, user)
                self._backup_original_launch_options(history, appid, value, user)
        except UnicodeDecodeError as error:
            raise RuntimeError("Cannot access ~/.dlo: Invalid UTF-8 in backup.") from error
        except OSError as error:
            raise RuntimeError(f"Cannot access ~/.dlo: {error.strerror or error}") from error

    async def backup_original_launch_options(self, appid, command, expected_account=None):
        await asyncio.to_thread(self._history_operation, "save", expected_account, appid, command)

    async def get_original_launch_options_backups(self, appid, expected_account=None):
        return await asyncio.to_thread(self._history_operation, "list", expected_account, appid)

    async def delete_original_launch_options_backup(self, appid, backup_id, expected_account=None):
        if not isinstance(backup_id, str) or Path(backup_id).name != backup_id:
            raise ValueError("Invalid backup ID.")
        await asyncio.to_thread(self._history_operation, "delete", expected_account, appid, backup_id)

    async def delete_original_launch_options_backups(self, appid, expected_account=None):
        await asyncio.to_thread(self._history_operation, "delete", expected_account, appid)

    def _seed_history(self, history, settings, user):
        if storage.checked_path(history, directory=True):
            return
        for appid, profile in (settings or {}).get("profiles", {}).items():
            if not appid.isascii() or not appid.isdigit():
                continue
            command = profile.get("originalLaunchOptions")
            if isinstance(command, str) and not self._is_dlo_launch_options_command(command):
                self._backup_original_launch_options(history, appid, command, user)

    async def backup_existing_original_launch_options(self):
        try:
            await asyncio.to_thread(self._history_operation, "seed")
        except (RuntimeError, TypeError, ValueError) as e:
            log(f"Failed to backup existing original launch options: {e}")

    async def cleanup(self):
        pass

    async def _main(self):
        self.loop = asyncio.get_event_loop()
        await self.prepare()

    async def _unload(self):
        await self.cleanup()

    async def _uninstall(self):
        # The desktop and games can keep using both launchers without Decky.
        await asyncio.to_thread(self._backup_settings_folder)

    async def _migration(self):
        pass
