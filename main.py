import asyncio
import contextlib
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
import runner_install

DECKY_USER_HOME = getattr(decky, "DECKY_USER_HOME", str(Path.home()))
SETTINGS_FOLDER_NAME = '.dlo'
SETTINGS_FOLDER_PATH = os.path.join(DECKY_USER_HOME, SETTINGS_FOLDER_NAME)
SETTINGS_BACKUP_FOLDER_PATH = f"{SETTINGS_FOLDER_PATH}.backup"
SETTINGS_PATH = f"{os.path.join(SETTINGS_FOLDER_PATH, 'settings.json')}"
DEBUG_LOG_PATH = f"{os.path.join(SETTINGS_FOLDER_PATH, 'debug.log')}"
BACKUPS_PATH = f"{os.path.join(SETTINGS_FOLDER_PATH, 'backups')}"
JSON_FILE_LOCK = threading.RLock()
BACKUP_LOCK = threading.Lock()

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


class Plugin:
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

    async def get_steam_path(self) -> Path:
        steam_paths = [
            Path.home() / ".steam" / "steam",
            Path.home() / ".local" / "share" / "Steam",
            Path("/usr/share/steam"),
            Path.home() / ".steam" / "root",
            Path.home() / "snap" / "steam" / "common" / ".steam" / "steam",
            Path("/var/lib/flatpak/app/com.valvesoftware.Steam/home/.steam/steam"),
            Path.home() / ".var" / "app" / "com.valvesoftware.Steam" / "home" / ".steam" / "steam",
        ]

        for path in steam_paths:
            if path.exists():
                return path

        raise FileNotFoundError("Steam installation not found")

    async def get_localconfig_vdf_path(self) -> Path:
        userdata_path = (await self.get_steam_path()) / "userdata"

        if not userdata_path.exists():
            raise FileNotFoundError(f"Steam userdata directory not found at: {userdata_path}")

        try:
            # Find user directories (numeric directories)
            user_dirs = [d for d in userdata_path.iterdir() if d.is_dir() and d.name.isdigit()]
        except PermissionError as e:
            raise PermissionError(f"Permission denied accessing userdata directory: {userdata_path}") from e

        if not user_dirs:
            raise FileNotFoundError("No Steam user directories found")

        # Use the most recently modified user directory
        user_dir = max(user_dirs, key=lambda x: x.stat().st_mtime)
        localconfig_path = user_dir / "config" / "localconfig.vdf"

        if not localconfig_path.exists():
            raise FileNotFoundError(f"localconfig.vdf not found at: {localconfig_path}")

        return localconfig_path

    async def get_shortcuts_vdf_paths(self):
        userdata_path = (await self.get_steam_path()) / "userdata"

        if not userdata_path.exists():
            raise FileNotFoundError(
                f"Steam userdata directory not found at: {userdata_path}"
            )

        try:
            user_dirs = [
                d for d in userdata_path.iterdir()
                if d.is_dir() and d.name.isdigit()
            ]
        except PermissionError as e:
            raise PermissionError(
                f"Permission denied accessing userdata directory: {userdata_path}"
            ) from e

        user_dirs.sort(key=lambda x: x.stat().st_mtime, reverse=True)
        return [
            user_dir / "config" / "shortcuts.vdf"
            for user_dir in user_dirs
            if (user_dir / "config" / "shortcuts.vdf").exists()
        ]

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

    async def get_shortcut_launch_options(self, appid):
        try:
            shortcuts_vdf_paths = await self.get_shortcuts_vdf_paths()
            return await asyncio.to_thread(
                self._get_shortcut_launch_options,
                appid,
                shortcuts_vdf_paths,
            )
        except (OSError, IOError, TypeError, ValueError) as e:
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

    def _write_json(self, file_path, data):
        try:
            # Share the desktop directory lock, and never publish a stale
            # whole-library snapshot over another client's atomic save.
            with JSON_FILE_LOCK, runner_install.library_lock(Path(file_path).parent):
                if hasattr(self, "_revision") and self._revision != self._settings_revision():
                    raise RuntimeError("~/.dlo/settings.json changed. Refresh before editing.")
                # Replace a symlink's target, preserving the link itself.
                path = Path(file_path).resolve()
                path.parent.mkdir(parents=True, exist_ok=True)
                try:
                    mode = stat.S_IMODE(path.stat().st_mode)
                except FileNotFoundError:
                    mode = None

                temporary_path = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
                # 'x' respects the creation umask, unlike a fixed chmod(0644).
                temporary_file = temporary_path.open('x', encoding='utf-8')
                try:
                    with temporary_file as f:
                        if mode is not None:
                            os.fchmod(f.fileno(), mode)
                        json.dump(data, f, indent=4)
                        f.flush()
                        os.fsync(f.fileno())
                    # A failed preservation must also block direct saves, even
                    # if the caller ignored an earlier read failure.
                    self._read_json(path)
                    os.replace(temporary_path, path)
                    if hasattr(self, "_revision"):
                        self._revision = self._settings_revision()
                    self._sync_json_directory(path.parent)
                finally:
                    with contextlib.suppress(OSError):
                        temporary_path.unlink()
        except (OSError, IOError, TypeError) as e:
            log(f"Failed to write JSON to {file_path}: {e}")
            raise

    def _read_json(self, file_path):
        with JSON_FILE_LOCK:
            path = Path(file_path).resolve()
            try:
                with path.open('rb') as f:
                    contents = f.read()
                    mode = stat.S_IMODE(os.fstat(f.fileno()).st_mode)
            except FileNotFoundError:
                return None

            try:
                return json.loads(contents.decode('utf-8'))
            except ValueError:
                # Copy the bytes we read, never rename a possibly newer file.
                # Keep the original in place until a successful atomic save.
                self._preserve_corrupt_json(path, contents, mode)
                return None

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
        return info

    async def set_settings(self, data):
        return await asyncio.to_thread(self._write_json, SETTINGS_PATH, data)

    def _settings_revision(self):
        try:
            meta = Path(SETTINGS_PATH).stat()
            return meta.st_dev, meta.st_ino, meta.st_mtime_ns, meta.st_size
        except FileNotFoundError:
            return None

    def _load_settings(self):
        with JSON_FILE_LOCK:
            before = self._settings_revision()
            result = self._read_json(SETTINGS_PATH)
            self._revision = before
            return result

    async def get_settings(self):
        return await asyncio.to_thread(self._load_settings)

    def _get_backup_folder_path(self, appid):
        appid = str(appid)
        if not appid.isdigit():
            raise ValueError(f"Invalid Steam app id: {appid}")

        root = Path(BACKUPS_PATH)
        folder = root / appid
        for directory in (root, folder):
            try:
                mode = directory.lstat().st_mode
            except FileNotFoundError:
                break
            if not stat.S_ISDIR(mode):
                raise NotADirectoryError(f"Expected a backup directory: {directory.name}")
        return folder

    def _is_dlo_launch_options_command(self, command):
        return (
            COMMAND in command
            or SHORT_SH_COMMAND_PATH in command
            or FULL_SH_COMMAND_PATH in command
        )

    def _write_backup(self, path, command):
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
            os.link(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)

    def _backup_original_launch_options(self, appid, command):
        if not command.strip():
            return
        folder = self._get_backup_folder_path(appid)
        folder.mkdir(parents=True, exist_ok=True)
        timestamp = datetime.now().astimezone().isoformat(timespec='microseconds')
        self._write_backup(folder / f"{timestamp}.txt", command)

    def _backup_original_launch_options_with_existing(self, appid, command):
        # As on desktop, an unreadable history must not be extended blindly.
        self._get_original_launch_options_backups(appid)
        self._backup_existing_original_launch_options()
        # The live Steam adapter has already classified the field. An
        # unmanaged command can contain the launcher path as literal text.
        self._backup_original_launch_options(appid, command)

    def _get_original_launch_options_backups(self, appid):
        folder = self._get_backup_folder_path(appid)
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
            if not stat.S_ISREG(path.lstat().st_mode):
                raise OSError("Expected a regular backup file.")
            backups.append({
                "id": path.name,
                "date": timestamp.isoformat(),
                "command": path.read_bytes().decode("utf-8"),
            })
        backups.sort(key=lambda backup: backup["date"], reverse=True)
        return backups

    def _delete_original_launch_options_backups(self, appid, backup_id=None):
        folder = self._get_backup_folder_path(appid)
        # Read all requested rows before removing any. Keep the original
        # bytes and filenames available if an unlink fails partway through.
        rows = self._get_original_launch_options_backups(appid)
        removed = []
        try:
            for row in rows:
                if backup_id is None or row["id"] == backup_id:
                    (folder / row["id"]).unlink()
                    removed.append(row)
        except OSError as error:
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

    def _history_operation(self, operation, *args):
        # Do not let a local Show, Apply or Delete observe a partial clear.
        with BACKUP_LOCK:
            try:
                return operation(*args)
            except UnicodeDecodeError as error:
                raise RuntimeError("Cannot access ~/.dlo: Invalid UTF-8 in backup.") from error
            except OSError as error:
                raise RuntimeError(
                    f"Cannot access ~/.dlo: {error.strerror or error}"
                ) from error

    async def backup_original_launch_options(self, appid, command):
        await asyncio.to_thread(
            self._history_operation, self._backup_original_launch_options_with_existing,
            appid, command,
        )

    async def get_original_launch_options_backups(self, appid):
        return await asyncio.to_thread(
            self._history_operation, self._get_original_launch_options_backups, appid,
        )

    async def delete_original_launch_options_backup(self, appid, backup_id):
        if not isinstance(backup_id, str) or Path(backup_id).name != backup_id:
            raise ValueError("Invalid backup ID.")
        await asyncio.to_thread(
            self._history_operation, self._delete_original_launch_options_backups,
            appid, backup_id,
        )

    async def delete_original_launch_options_backups(self, appid):
        await asyncio.to_thread(
            self._history_operation, self._delete_original_launch_options_backups, appid,
        )

    def _backup_existing_original_launch_options(self):
        backups_path = Path(BACKUPS_PATH)
        if backups_path.exists():
            return

        backups_path.mkdir(parents=True, exist_ok=True)
        settings = self._read_json(SETTINGS_PATH)
        profiles = settings.get("profiles") if isinstance(settings, dict) else None
        if not isinstance(profiles, dict):
            return

        for appid, profile in profiles.items():
            if not str(appid).isdigit():
                continue

            if not isinstance(profile, dict):
                continue

            original_launch_options = profile.get("originalLaunchOptions")
            if (not isinstance(original_launch_options, str)
                    or self._is_dlo_launch_options_command(original_launch_options)):
                continue

            self._backup_original_launch_options(appid, original_launch_options)

    async def backup_existing_original_launch_options(self):
        try:
            await asyncio.to_thread(
                self._history_operation, self._backup_existing_original_launch_options,
            )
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
