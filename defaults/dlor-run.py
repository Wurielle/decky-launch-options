"""Windows recipe launcher, installed as ~/.dlor/run.py."""
import _winapi
from contextlib import contextmanager, suppress
import ctypes
import datetime
import hashlib
import http.client
import msvcrt
import os
from pathlib import Path
import re
import ssl
import stat
import subprocess
import sys
import tempfile
import time
import urllib.parse


ROOT = Path(__file__).absolute().parent
REPOSITORY = "Wurielle/decky-launch-options-recipes"
HOST = "raw.githubusercontent.com"
MAX_BYTES = 1024 * 1024


class InvalidRecipe(ValueError):
    pass


def report(message, log=None):
    for stream in (sys.stderr, log):
        if stream is not None:
            with suppress(OSError, UnicodeError):
                print(message, file=stream, flush=True)


@contextmanager
def guarded(path, *, directory=False, lock=False):
    # Open the reparse point itself. Hold each parent without delete sharing
    # so it cannot be swapped out underneath a cache read, write or execution.
    flags = 0x00200000  # FILE_FLAG_OPEN_REPARSE_POINT
    share = 0 if lock else 1  # Exclusive lock, otherwise FILE_SHARE_READ
    if directory:
        flags |= 0x02000000  # FILE_FLAG_BACKUP_SEMANTICS
        share |= 2  # FILE_SHARE_WRITE is required to rename children.
    deadline = time.monotonic() + 100
    while True:
        try:
            handle = _winapi.CreateFile(
                str(path), _winapi.GENERIC_READ, share, 0,
                4 if lock else _winapi.OPEN_EXISTING, flags, 0,  # OPEN_ALWAYS for locks
            )
            break
        except OSError as error:
            if not lock or error.winerror != 32 or time.monotonic() >= deadline:
                raise
            time.sleep(0.05)
    fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    try:
        info = os.fstat(fd)
        if (info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
                or (directory and not stat.S_ISDIR(info.st_mode))
                or (not directory and (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1))):
            raise PermissionError(f"Unsafe recipe path: {path}")
        yield fd
    finally:
        os.close(fd)


@contextmanager
def subdirectory(parent, name):
    path = parent / name
    with suppress(FileExistsError):
        path.mkdir(mode=0o700)
    with guarded(path, directory=True):
        yield path


@contextmanager
def run_log():
    stamp = datetime.datetime.now().strftime("%Y-%m-%dT%H-%M-%S.%f")
    try:
        with subdirectory(ROOT, "logs") as logs, subdirectory(logs, "run") as folder:
            log = (folder / f"{stamp}.{os.getpid()}.log").open("x", encoding="utf-8")
            with suppress(OSError):
                for path in sorted(folder.glob("*.log"))[:-10]:
                    info = path.lstat()
                    if (stat.S_ISREG(info.st_mode)
                            and not info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT):
                        with suppress(OSError):
                            path.unlink()
    except OSError as error:
        report(f"Warning: could not enable recipe logging: {error}")
        log = None
    try:
        yield log
    finally:
        if log is not None:
            with suppress(OSError):
                log.close()


def valid_script(data):
    # cmd.exe has no parse-only mode. Reject empty, binary and HTML responses
    # before publication, including when reading an existing cache entry.
    return (0 < len(data) <= MAX_BYTES and b"\0" not in data
            and bool(data.strip()) and not data.lstrip().startswith(b"<"))


def request(path, deadline):
    target = path
    for _ in range(6):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("Recipe download timed out.")
        connection = http.client.HTTPSConnection(HOST, timeout=min(remaining, 10))
        try:
            connection.request("GET", target)
            with connection.getresponse() as response:
                if response.status in (301, 302, 303, 307, 308):
                    location = response.getheader("Location")
                    if not location:
                        raise ValueError("Missing redirect location.")
                    redirect = urllib.parse.urljoin(f"https://{HOST}{target}", location)
                    url = urllib.parse.urlsplit(redirect)
                    if url.scheme != "https" or url.netloc != HOST or url.path != path:
                        raise ValueError("Unsafe recipe redirect.")
                    target = url.path + ("?" + url.query if url.query else "")
                    continue
                if response.status in (408, 429, 500, 502, 503, 504):
                    raise OSError(f"HTTP {response.status}")
                if response.status != 200:
                    raise ValueError(f"HTTP {response.status}")
                size = response.length
                data = bytearray()
                while chunk := response.read1(65536):
                    data.extend(chunk)
                    if len(data) > MAX_BYTES or time.monotonic() > deadline:
                        raise ValueError("Recipe download exceeded the size or time limit.")
                if size is not None and len(data) != size:
                    raise OSError("Incomplete recipe download.")
                if not valid_script(data):
                    raise ValueError("Invalid or empty recipe script.")
                return bytes(data)
        finally:
            connection.close()
    raise ValueError("Too many recipe redirects.")


def download(path, log):
    report(f"Downloading https://{HOST}{path}", log)
    deadline = time.monotonic() + 90
    for attempt in range(4):
        try:
            return request(path, min(deadline, time.monotonic() + 60))
        except ssl.SSLCertVerificationError:
            raise
        except (OSError, http.client.HTTPException):
            if attempt == 3 or time.monotonic() >= deadline:
                raise
            time.sleep(1)


@contextmanager
def snapshot(folder, data):
    fd, name = tempfile.mkstemp(suffix=".cmd", dir=folder)
    path = Path(name)
    try:
        with os.fdopen(fd, "wb") as file:
            file.write(data)
        yield path
    finally:
        path.unlink(missing_ok=True)


def read_file(path, limit):
    try:
        with guarded(path) as fd:
            return os.read(fd, limit + 1)
    except FileNotFoundError:
        return b""


def acquire(recipe, script, pin, log):
    if not all(re.fullmatch("[a-z0-9]+(-[a-z0-9]+)*", name) for name in (recipe, script)):
        raise InvalidRecipe("Invalid recipe or script name (omit .cmd).")
    if pin is not None and not re.fullmatch("[a-f0-9]{40}", pin):
        raise InvalidRecipe("Invalid full commit SHA.")
    repository = os.environ.get("DLOR_REPOSITORY", REPOSITORY)
    if not re.fullmatch("[a-zA-Z0-9_-][a-zA-Z0-9_.-]*/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*", repository):
        raise InvalidRecipe("Invalid repository, expected owner/repository.")
    revision = pin or "refs/heads/dev"
    report(f"Starting {recipe}/{script} at {revision}", log)
    path = f"/{repository}/{revision}/recipes/{recipe}/scripts/{script}.cmd"
    if pin is None:
        return download(path, log)

    # The full path also separates Windows commands from Linux cache entries.
    key = hashlib.sha256(path.encode("ascii")).hexdigest()
    with (subdirectory(ROOT, "cache") as cache, subdirectory(cache, "commands") as commands,
          guarded(commands / f"{key}.lock", lock=True), subdirectory(commands, key) as entry):
        command = entry / "command.cmd"
        checksum = entry / "sha256"
        data = read_file(command, MAX_BYTES)
        digest = read_file(checksum, 65)
        if valid_script(data) and digest == hashlib.sha256(data).hexdigest().encode() + b"\n":
            report(f"Using verified cached command {key}", log)
            return data

        # Trust the first HTTPS fetch. A crash between replacements gives a
        # digest mismatch on next use, never a partial executable.
        data = download(path, log)
        with snapshot(entry, data) as staged:
            staged.replace(command)
        with snapshot(entry, hashlib.sha256(data).hexdigest().encode() + b"\n") as staged:
            staged.replace(checksum)
        return data


def execute(data, install, log):
    # Expand only these two quoted paths, once. Never interpolate game argv
    # into cmd.exe, including when install paths contain %variables% or &.
    if any(c in install for c in '"\r\n'):
        raise ValueError("Invalid install folder.")
    system = ctypes.create_unicode_buffer(32768)
    if not ctypes.windll.kernel32.GetSystemDirectoryW(system, len(system)):
        raise ctypes.WinError()
    cmd = Path(system.value) / "cmd.exe"
    with snapshot(ROOT, data) as path, guarded(path) as fd:
        if os.read(fd, MAX_BYTES + 1) != data:
            raise PermissionError("Recipe snapshot changed.")
        env = dict(os.environ, DLOR_HELPER=str(path), DLOR_INSTALL=install)
        return subprocess.call(
            f'"{cmd}" /d /v:off /s /c ""%DLOR_HELPER%" "%DLOR_INSTALL%""',
            executable=cmd, env=env, stdout=log, stderr=subprocess.STDOUT,
        )


def split_command(args):
    if len(args) >= 4 and args[2] == "--":
        return None, args[3:]
    if len(args) >= 5 and args[3] == "--":
        return args[2], args[4:]
    raise InvalidRecipe("Missing -- or game command.")


def install_folder(game):
    if install := os.environ.get("STEAM_COMPAT_INSTALL_PATH"):
        return install
    # DLO can stack several recipe prefixes. Skip its own nested launchers
    # when locating the game, without touching the actual argument vector.
    while (len(game) >= 7 and game[:2] == [sys.executable, "-IB"]
           and Path(game[2]) == ROOT / "run.py"):
        _, game = split_command(game[3:])
    return str(Path(game[0]).absolute().parent)


def main(args):
    try:
        pin, game = split_command(args)
    except InvalidRecipe:
        report("Usage: ~/.dlor/run <recipe-name> <script-name> [commit-sha] -- <game command...>")
        report("A full commit SHA is recommended. Omitting it downloads from the dev branch.")
        return 2

    status = 1
    try:
        with guarded(ROOT, directory=True), run_log() as log:
            try:
                data = acquire(args[0], args[1], pin, log)
                status = execute(data, install_folder(game), log)
            except InvalidRecipe as error:
                status = 2
                report(f"Error: {error}", log)
            except Exception as error:
                report(f"Error: {error}", log)
            report(f"run finished with exit status {status}.", log)
    except Exception as error:
        report(f"Error: {error}")
    if status:
        report(f"Recipe helper failed (exit {status}). Continuing game launch.")
    return subprocess.call(game)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
