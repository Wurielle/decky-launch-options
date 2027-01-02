"""Shared Linux installer. Decky imports this module. Tauri embeds it and the
same four assets, and runs it with isolated system Python, never a home script.
"""
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import uuid

# Publish dependencies before either entry point, with the DLO switch last.
FILES = ("run.py", "shared.py", "dlor-run.sh", "dlo-run.sh")
# Byte identities of released sources, not a version supplied by another file.
# When changing a runtime file, retain its previous digest here.
OLD_PYTHON = {
    "09bb5939b7180ef4a9b2685611eb3a1943cc5e6772b0ef699b930f4eafc60c9c",  # b232ed2
    "755f44d0e1029b72e536b41804b3ce0e2ec844f2d3ef7466cf4cc24dad56b72b",  # 0c3c3a3
    "ae4e9bbd5ec31b0eb96c4878dc8682a8bcb0bd01d7e85ad5e1609615cc6cfa36",  # 208fea9
    "0868176f00c1e5d5da0df34845b1550158b526c62b982871471b1f09c97e2c39",  # 25eb976
    "3dcf6e2a411dd8097f0287ba7e1a08fa1d1c8f7b0e3d813f251e82bf19667bd1",  # 7a1b793
    "a4358fa858c52a6d6454d22ebf6aa52b59e73c738f0aaf143fd8c21160255b47",  # f032bdc
    "b9bfc908cb13eeb223fd91803f9b5cdc5cb8166387adff9564de068017b496d2",  # e3e1959
}
OLD_DESKTOP = b'''#!/bin/bash
if [[ -x /usr/bin/python3 && -f "$HOME/.dlo/desktop/run.py" ]]; then
    export STEAM_COMPAT_APP_ID="${STEAM_COMPAT_APP_ID:-${SteamAppId:-}}"
    exec /usr/bin/python3 -EsB "$HOME/.dlo/desktop/run.py" "$@"
fi
exec "$@"
'''
OLD_DECKY = re.compile(rb'''#!/bin/bash
if command -v python &> /dev/null && \[ -f "(/[^\n\r"$`\\]+/run\.py)" \]; then
    (?:exec )?python "\1" "\$@"
else
    exec "\$@"
fi
''')
PASSTHROUGH = b'#!/bin/bash\nexec "$@"\n'


def packaged_files(root):
    # The Decky CLI flattens defaults/ into the plugin directory.
    files = []
    for name in FILES:
        path = root / name
        if name.endswith(".sh") and not path.exists():
            path = root / "defaults" / name
        files.append(path.read_bytes().replace(b"\r\n", b"\n"))
    return files


@contextlib.contextmanager
def directory(path, *, create=False):
    if create:
        path.mkdir(mode=0o700, exist_ok=True)
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if info.st_uid != os.geteuid() or info.st_mode & 0o022:
            raise PermissionError(f"Unsafe runtime directory: {path}")
        yield fd
    finally:
        os.close(fd)


@contextlib.contextmanager
def library_lock(path):
    with directory(path, create=True) as fd:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield os.fstat(fd)


def _read(fd, name):
    try:
        info = os.stat(name, dir_fd=fd, follow_symlinks=False)
    except FileNotFoundError:
        return None, None
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
            or info.st_nlink != 1 or info.st_mode & 0o022 or info.st_size > 1024 * 1024):
        raise PermissionError(f"Unsafe shared runtime file: {name}")
    with os.fdopen(os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK,
                           dir_fd=fd), "rb") as stream:
        if not os.path.samestat(info, os.fstat(stream.fileno())):
            raise RuntimeError(f"Shared runtime changed: {name}")
        return stream.read(), info


def _known_python(data, current):
    return data is None or data == current or hashlib.sha256(data).hexdigest() in OLD_PYTHON


def _legacy(home, contents, python, shared):
    if contents == PASSTHROUGH:
        # Only migrate the original uninstaller's matching backup, never a
        # user's intentionally disabled two-line launcher on its own.
        try:
            with directory(home / ".dlo.backup") as backup:
                return _read(backup, "run")[0] == PASSTHROUGH
        except FileNotFoundError:
            return False
    if contents == OLD_DESKTOP:
        path = home / ".dlo" / "desktop"
    else:
        match = OLD_DECKY.fullmatch(contents)
        if not match:
            return False
        path = Path(os.fsdecode(match[1])).parent
    if ".." in path.parts or path.is_symlink():
        return False
    # Retired plugin directories can be missing. Do not execute, copy, or
    # overwrite a customized delegate. A plugin installation may be root-owned.
    for name, current in (("run.py", python), ("shared.py", shared)):
        source = path / name
        try:
            meta = source.lstat()
        except FileNotFoundError:
            continue
        if not stat.S_ISREG(meta.st_mode) or meta.st_size > 1024 * 1024:
            return False
        data = source.read_bytes()
        if data != current and not (name == "run.py" and _known_python(data, current)):
            return False
    return True


def _same(fd, name, previous):
    try:
        meta = os.stat(name, dir_fd=fd, follow_symlinks=False)
    except FileNotFoundError:
        return previous is None
    return (previous is not None and os.path.samestat(meta, previous)
            and meta.st_mtime_ns == previous.st_mtime_ns and meta.st_mode == previous.st_mode)


def _publish(changes):
    # Keep all old inodes until the last directory sync, so a failed update
    # can restore the working pair without needing additional free space.
    with contextlib.ExitStack() as cleanup:
        staged = []
        for fd, name, previous, payload, mode in changes:
            tmp = f".{name}.{uuid.uuid4().hex}"
            with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL,
                                   mode, dir_fd=fd), "wb") as stream:
                cleanup.callback(_unlink, fd, tmp)
                os.fchmod(stream.fileno(), mode)
                stream.write(payload)
                stream.flush()
                os.fsync(stream.fileno())
                new = os.fstat(stream.fileno())
            backup = tmp + ".previous"
            if previous is not None:
                os.link(name, backup, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
                cleanup.callback(_unlink, fd, backup)
            staged.append((fd, name, previous, tmp, backup, new))
        applied = []
        try:
            for fd, name, previous, tmp, backup, new in staged:
                if not _same(fd, name, previous):
                    raise RuntimeError(f"Shared runtime changed: {name}")
                if previous is None:
                    os.link(tmp, name, src_dir_fd=fd, dst_dir_fd=fd)
                else:
                    os.replace(tmp, name, src_dir_fd=fd, dst_dir_fd=fd)
                applied.append((fd, name, previous, backup, new))
                os.fsync(fd)
        except BaseException:
            for fd, name, previous, backup, new in reversed(applied):
                if not _same(fd, name, new):
                    continue
                if previous is None:
                    _unlink(fd, name)
                else:
                    os.replace(backup, name, src_dir_fd=fd, dst_dir_fd=fd)
            raise


def _unlink(fd, name):
    with contextlib.suppress(FileNotFoundError):
        os.unlink(name, dir_fd=fd)


def _targets(dlo, dlor, files):
    python, shared, recipes, launcher = files
    return ((dlo, "run.py", python, 0o600), (dlo, "shared.py", shared, 0o600),
            (dlor, "run", recipes, 0o700), (dlo, "run", launcher, 0o700))


def ready(home, files):
    try:
        with directory(home / ".dlo") as dlo, directory(home / ".dlor") as dlor:
            for fd, name, payload, mode in _targets(dlo, dlor, files):
                data, meta = _read(fd, name)
                if data != payload or meta.st_mode & mode != mode:
                    return False
    except (OSError, RuntimeError):
        return False
    return True


def install(home, files, locked):
    """The host holds flock on the .dlo directory across install and save."""
    python, shared, _, _ = files
    if not all(files) or not all(os.access(path, os.X_OK)
                                 for path in ("/usr/bin/python3", "/bin/bash")):
        raise RuntimeError("Shared launchers require Bash, Python 3 and all bundled files.")
    with directory(home / ".dlo") as dlo, directory(home / ".dlor", create=True) as dlor:
        info = os.fstat(dlo)
        if (info.st_dev, info.st_ino) != locked:
            raise RuntimeError("The launch options directory changed.")
        changes = []
        for fd, name, payload, mode in _targets(dlo, dlor, files):
            data, meta = _read(fd, name)
            if data == payload and meta.st_mode & mode == mode:
                continue
            if data is not None:
                if not meta.st_mode & stat.S_IWUSR:
                    raise PermissionError(f"Shared runtime file is read-only: {name}")
                if (data != payload
                        and not (name == "run.py" and _known_python(data, python))
                        and not (fd == dlo and name == "run" and _legacy(home, data, python, shared))):
                    root = ".dlo" if fd == dlo else ".dlor"
                    raise RuntimeError(f"Unrecognized or newer ~/{root}/{name}. No launcher was replaced.")
            changes.append((fd, name, meta, payload, mode))
        _publish(changes)


if __name__ == "__main__":
    try:
        install(Path(sys.argv[1]), [s.encode() for s in json.load(sys.stdin.buffer)],
                (int(sys.argv[2]), int(sys.argv[3])))
    except Exception as error:
        sys.exit(f"Cannot set up shared launchers: {error}")
