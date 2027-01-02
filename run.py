import datetime
import json
import os
import re
import shutil
import stat
import sys
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import NamedTuple, Optional

WINDOWS = sys.platform == 'win32'
if WINDOWS:
    # Isolated embedded Python does not put the script directory on sys.path.
    sys.path.append(str(Path(__file__).resolve().parent))

from shared import SETTINGS_FOLDER_PATH, SETTINGS_PATH

LOG_FILE = os.path.join(SETTINGS_FOLDER_PATH, 'debug.log')
DLO_COMMAND_PATH = os.path.join(SETTINGS_FOLDER_PATH, 'run')
DEFAULT_ENVIRONMENT_VARIABLE_MERGES = [
    {"name": "WINEDLLOVERRIDES", "delimiter": ";"},
    {"name": "MANGOHUD_CONFIG", "delimiter": ","},
    {"name": "DXVK_CONFIG", "delimiter": ";"},
    {"name": "VKD3D_CONFIG", "delimiter": ","},
    {"name": "DXVK_HUD", "delimiter": ","},
    {"name": "RADV_PERFTEST", "delimiter": ","},
]


STEAM_ID_BASE = 76561197960265728
ACCOUNT_ERROR = "Cannot identify the active account. Sign in to the intended account and refresh."
PENDING = ".settings-pending.json"


def valid_account(value):
    return type(value) is int and 0 < value <= 0xFFFFFFFF


def _parse_account(text, base=0):
    if text.isascii() and text.isdecimal() and len(text) <= 20:
        value = int(text) - base
        if valid_account(value):
            return value
    raise ValueError(ACCOUNT_ERROR)


def _login_account(contents):
    # The installed launcher has only the standard library. Parse KeyValues
    # structurally so a name, comment or nested string cannot impersonate a flag.
    tokens = re.compile(r'\s+|//[^\n]*|"(?:[^"\\]|\\.)*"|[{}]|[^\s{}"]+')
    stream = (m[0] for m in tokens.finditer(contents)
              if not m[0].isspace() and not m[0].startswith("//"))

    def fields(nested):
        result = {}
        for key in stream:
            if key == "}" and nested:
                return result
            value = next(stream, None)
            key = key.strip('"').lower()
            if key in ("{", "}") or key in result or value in (None, "}"):
                raise ValueError(ACCOUNT_ERROR)
            result[key] = fields(True) if value == "{" else value.strip('"')
        if nested:
            raise ValueError(ACCOUNT_ERROR)
        return result

    # Reject unterminated quotes, which finditer would otherwise skip.
    if tokens.sub("", contents):
        raise ValueError(ACCOUNT_ERROR)
    users = fields(False).get("users")
    if not isinstance(users, dict):
        raise ValueError(ACCOUNT_ERROR)
    ids = set()
    recent = None
    for key, details in users.items():
        user = _parse_account(key, STEAM_ID_BASE)
        if user in ids or not isinstance(details, dict):
            raise ValueError(ACCOUNT_ERROR)
        ids.add(user)
        flag = details.get("mostrecent", "0")
        if flag == "1" and recent is None:
            recent = user
        elif flag != "0":
            raise ValueError(ACCOUNT_ERROR)
    if not recent and len(ids) > 1:
        raise ValueError(ACCOUNT_ERROR)
    return recent or next(iter(ids), None)


def _steam_roots(home):
    client = os.environ.get("STEAM_COMPAT_CLIENT_INSTALL_PATH")
    if client and Path(client).is_absolute():
        yield Path(client)
        return
    data = os.environ.get("XDG_DATA_HOME")
    if data and Path(data).is_absolute():
        yield Path(data) / "Steam"
    for name in (".steam/steam", ".steam/root", ".local/share/Steam",
                 ".steam/debian-installation", "snap/steam/common/.steam/steam"):
        yield home / name
    flatpak = home / ".var/app/com.valvesoftware.Steam"
    for name in (".local/share/Steam", ".steam/steam", "data/Steam", "home/.steam/steam"):
        yield flatpak / name


def _offline_account(root):
    checked_path(root / "config", directory=True)
    contents = read_bytes(root / "config/loginusers.vdf")
    if contents is not None:
        user = _login_account(contents.decode("utf-8-sig"))
        if user:
            return user
    userdata = root / "userdata"
    if not checked_path(userdata, directory=True):
        return None
    ids = [int(d.name) for d in userdata.iterdir() if d.name.isascii() and d.name.isdecimal()
           and valid_account(int(d.name)) and stat.S_ISDIR(d.lstat().st_mode)]
    if len(ids) > 1:
        raise ValueError(ACCOUNT_ERROR)
    return next(iter(ids), None)


def linux_account(home, *, need_path=False):
    """Return (account, client path). Missing identity permits legacy use only."""
    users = {_parse_account(os.environ[key], base) for key, base in
             (("SteamID", STEAM_ID_BASE), ("SteamID64", STEAM_ID_BASE), ("SteamAccountID", 0))
             if key in os.environ}
    if len(users) > 1:
        raise ValueError(ACCOUNT_ERROR)
    user = next(iter(users), None)
    if user and not need_path:
        return user, None
    roots = set()
    for root in _steam_roots(home):
        root = root.resolve()
        if user:
            if (root / "userdata" / str(user)).is_dir():
                roots.add(root)
        elif (account := _offline_account(root)):
            users.add(account)
            roots.add(root)
    if len(users) > 1 or (need_path and len(roots) > 1):
        raise ValueError(ACCOUNT_ERROR)
    if need_path and not roots:
        raise FileNotFoundError("Steam installation not found")
    return next(iter(users), None), next(iter(roots), None)


def checked_path(path, *, directory=False):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if (getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
            or (directory and not stat.S_ISDIR(info.st_mode))
            or (not directory and (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1))):
        raise OSError(f"Unsafe launch options path: {path}")
    return info


def account_path(root, user, *, legacy=False):
    if not valid_account(user):
        raise ValueError(ACCOUNT_ERROR)
    for name in (("accounts", str(user)) if legacy else ("stores", "steam", str(user))):
        root = root / name
        checked_path(root, directory=True)
    return root


def read_bytes(path):
    info = checked_path(path)
    if info is None:
        return None
    with path.open("rb") as stream:
        if not os.path.samestat(info, os.fstat(stream.fileno())):
            raise OSError("Launch options changed while reading.")
        return stream.read()


def _json_object(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("Duplicate settings key.")
    return obj


def _invalid_constant(value):
    raise ValueError(f"Invalid settings number: {value}")


def decode_settings(data):
    result = json.loads(data.decode("utf-8"), object_pairs_hook=_json_object,
                        parse_constant=_invalid_constant)
    if not isinstance(result, dict):
        raise ValueError("Invalid launch options library.")
    return result


def _read_json(path):
    data = read_bytes(path)
    return decode_settings(data) if data is not None else None


def validate_settings(settings, *, catalog=False):
    if not isinstance(settings, dict):
        raise ValueError("Invalid launch options library.")
    if catalog:
        if (type(settings.get("_dloVersion")) is not int or settings["_dloVersion"] != 2
                or "profiles" in settings or "launchOptions" not in settings):
            raise ValueError("Invalid global launch options library.")
    elif "_dloVersion" in settings:
        raise ValueError("Unexpected launch options library version.")
    for key in ("launchOptions", "environmentVariableMerges"):
        entries = settings.get(key, [])
        if not isinstance(entries, list) or not all(isinstance(item, dict) for item in entries):
            raise ValueError("Invalid launch options library.")
    hidden = settings.get("hiddenLaunchOptions", [])
    if not isinstance(hidden, list) or not all(isinstance(key, str) for key in hidden):
        raise ValueError("Invalid hidden launch options.")
    profiles = settings.get("profiles", {})
    if not isinstance(profiles, dict):
        raise ValueError("Invalid launch options profiles.")
    for profile in profiles.values():
        if (not isinstance(profile, dict) or not isinstance(profile.get("state", {}), dict)
                or not all(isinstance(v, bool) for v in profile.get("state", {}).values())
                or not isinstance(profile.get("originalLaunchOptions", ""), str)
                or not isinstance(profile.get("overrideCommand", ""), str)
                or not isinstance(profile.get("overrideCommandEnabled", False), bool)
                or not isinstance(profile.get("disableAutoManageLaunchOptions", False), bool)):
            raise ValueError("Invalid launch options profile.")


def _validate_account(account):
    if not isinstance(account, dict) or set(account) != {"profiles"}:
        raise ValueError("Invalid account settings.")
    validate_settings(account)


def pending_settings(root):
    pending = _read_json(root / PENDING)
    if pending is not None:
        if (set(pending) != {"store", "accountId", "global", "account"}
                or pending["store"] != "steam" or not valid_account(pending["accountId"])):
            raise ValueError("Invalid pending settings.")
        validate_settings(pending["global"], catalog=True)
        _validate_account(pending["account"])
    return pending


def unversioned_root(root):
    """Inspect the on-disk root even when a pending save masks it."""
    catalog = _read_json(root / "settings.json")
    if catalog is None:
        return True
    scoped = "_dloVersion" in catalog
    validate_settings(catalog, catalog=scoped)
    return not scoped


def read_library(root, user, *, windows=False):
    """Return an ordinary settings snapshot and whether the root is versioned."""
    checked_path(root, directory=True)
    pending = pending_settings(root)
    catalog = pending["global"] if pending else _read_json(root / "settings.json")
    scoped = catalog is not None and "_dloVersion" in catalog
    if scoped:
        validate_settings(catalog, catalog=True)
        if user is None:
            raise ValueError(ACCOUNT_ERROR)
    elif windows and catalog is not None:
        raise ValueError("Invalid global launch options library.")
    if user is not None:
        folder = account_path(root, user)
        account = (pending["account"] if pending and pending["accountId"] == user
                   else _read_json(folder / "settings.json"))
        if account is not None:
            _validate_account(account)
            if not scoped:
                raise ValueError("Missing global launch options library.")
        elif windows:
            # Until this account has migrated, its complete old catalog must
            # travel with its profiles, even if another user has migrated.
            legacy = _read_json(account_path(root, user, legacy=True) / "settings.json")
            if legacy is not None:
                validate_settings(legacy)
                return legacy, scoped
    if scoped:
        merged = dict(catalog)
        del merged["_dloVersion"]
        merged.update(account or {"profiles": {}})
        return merged, True
    if windows:
        return None, False
    if catalog is not None:
        validate_settings(catalog)
        if user is not None:
            catalog.setdefault("profiles", {})
            catalog.setdefault("launchOptions", [])
    return catalog, False


def get_settings():
    root = Path(SETTINGS_PATH).parent
    try:
        if WINDOWS:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Valve\Steam\ActiveProcess") as key:
                user, kind = winreg.QueryValueEx(key, 'ActiveUser')
            if kind != winreg.REG_DWORD or not valid_account(user):
                return None
        else:
            user, _ = linux_account(root.parent)
        # Writers replace the global file last. Retry if a complete save
        # crossed the read, or if a journal appeared while reading the pair.
        for _ in range(3):
            checked_path(root, directory=True)
            before = checked_path(root / "settings.json"), checked_path(root / PENDING)
            settings, _ = read_library(root, user, windows=WINDOWS)
            if before == (checked_path(root / "settings.json"), checked_path(root / PENDING)):
                return settings
    except (OSError, ValueError, RuntimeError):
        return None


def get_steam_appid():
    if WINDOWS:
        value = os.environ.get('SteamAppId', '')
        if (len(value) <= 10 and value.isascii() and value.isdecimal()
                and 0 < int(value) <= 0xFFFFFFFF):
            return str(int(value))
        return None

    appid_arg = next((arg for arg in sys.argv if "AppId=" in arg), None)

    if appid_arg:
        return appid_arg.split("=")[1]

    compat_appid = os.environ.get("STEAM_COMPAT_APP_ID")
    if compat_appid:
        return compat_appid

    return None


def _to_uint32(value):
    return int(value) & 0xFFFFFFFF


def is_non_steam_appid(appid):
    try:
        return _to_uint32(appid) >= 0x80000000
    except (TypeError, ValueError):
        return False


def is_env_assignment(part):
    # Looser than the shell on purpose: names like OptiScaler_V-Sync_X are
    # valid for execve and already used in recipes. A / in the key means a path.
    key, separator, _ = part.partition('=')
    return (bool(key and separator) and not part.startswith('-') and '/' not in key
            and not (WINDOWS and '\\' in key))


def split_command_args(raw_command):
    if WINDOWS:
        import ctypes
        from ctypes import wintypes

        # argv[0] has special quoting rules. Parse every option as an argument.
        # Indexing gives us private function pointers. Setting the signatures
        # must not mutate ctypes' shared functions when previewing a draft.
        split = ctypes.windll.shell32['CommandLineToArgvW']
        split.argtypes = [wintypes.LPCWSTR, ctypes.POINTER(ctypes.c_int)]
        split.restype = ctypes.POINTER(wintypes.LPWSTR)
        free = ctypes.windll.kernel32['LocalFree']
        free.argtypes = [wintypes.HLOCAL]
        free.restype = wintypes.HLOCAL
        count = ctypes.c_int()
        argv = split('dlo ' + raw_command, ctypes.byref(count))
        if not argv:
            raise ctypes.WinError()
        try:
            return argv[1:count.value]
        finally:
            free(argv)

    try:
        import shlex
        return shlex.split(raw_command)
    except ValueError:
        return raw_command.split()


def split_unquoted_and_chain(raw_command):
    """Split a command on unquoted, unescaped && shell operators."""
    parts = []
    part_start = 0
    quote = None
    escaped = False
    index = 0

    while index < len(raw_command):
        char = raw_command[index]

        if escaped:
            escaped = False
            index += 1
            continue

        if (WINDOWS and char == '^' and not quote) or (
                not WINDOWS and char == '\\' and quote != "'"):
            escaped = True
            index += 1
            continue

        if quote:
            if char == quote:
                quote = None
            index += 1
            continue

        if char == '"' or (not WINDOWS and char == "'"):
            quote = char
            index += 1
            continue

        if raw_command[index:index + 2] == '&&':
            parts.append(raw_command[part_start:index].strip())
            part_start = index + 2
            index += 2
            continue

        index += 1

    parts.append(raw_command[part_start:].strip())
    return parts


def split_pre_commands(raw_command):
    """Extract shell commands chained before the final launch expression."""
    chain = split_unquoted_and_chain(raw_command)
    if len(chain) == 1 or any(not part for part in chain):
        return [], raw_command

    # Pre-launch chains only apply when %command% is in the final segment. A
    # chain after the game would be a post-launch hook with different lifetime
    # semantics, so leave it to the ordinary parser for now.
    command_segments = [
        index
        for index, part in enumerate(chain)
        if '%command%' in split_command_args(part)
    ]
    if command_segments and command_segments != [len(chain) - 1]:
        return [], raw_command

    return chain[:-1], chain[-1]


def is_dlo_command(part):
    """True for DLO's own ~/.dlo/run, however the path is written."""
    if WINDOWS:
        path = Path(os.path.expanduser(os.path.expandvars(part)))
        runner = Path(DLO_COMMAND_PATH)
        return path in (runner, runner.with_suffix('.cmd'), runner.with_suffix('.py'))
    return os.path.realpath(os.path.expanduser(part)) == os.path.realpath(DLO_COMMAND_PATH)


def _is_preview_runner(part):
    """Recognize the launcher's own spelling without expanding or probing a supplied path."""
    if WINDOWS:
        path = PureWindowsPath(part)
        return (path.parent in (PureWindowsPath(SETTINGS_FOLDER_PATH),
                                PureWindowsPath('~/.dlo'), PureWindowsPath('%USERPROFILE%/.dlo'))
                and path.name.lower() in ('run', 'run.cmd', 'run.py'))
    return PurePosixPath(part) in (PurePosixPath('~/.dlo/run'), PurePosixPath(SETTINGS_FOLDER_PATH) / 'run')


def is_windows_runner(command):
    # Also catch cmd.exe /d /s /c ""...\.dlo\run.cmd" %command%" where
    # CommandLineToArgvW alone cannot recover the inner quoted path.
    import re
    prefix = command.partition('%command%')[0]
    return bool(re.search(r'(?i)(?:^|[/\\])\.dlo[/\\]run(?:\.cmd|\.py)?(?=["\s]|$)', prefix))


def parse_launch_option(raw_command, *, is_runner=is_dlo_command):
    """
    Parse a launch option string into its components.

    Returns:
        dict with keys:
        - 'env_vars': dict of {key: value} environment variables
        - 'pre_commands': shell commands chained with && before the launch
        - 'prefix': list of tokens before %command% (excluding env vars)
        - 'suffix': list of tokens after %command% (game args/flags)
    """
    if not raw_command or not raw_command.strip():
        return {
            'env_vars': {},
            'pre_commands': [],
            'prefix': [],
            'suffix': [],
        }

    pre_commands, launch_command = split_pre_commands(raw_command)
    parts = split_command_args(launch_command)
    if WINDOWS:
        pre_commands = [cmd for cmd in pre_commands if not is_windows_runner(cmd)]
        if is_windows_runner(launch_command):
            # Preserve other options around a directly invoked launcher.
            # A nested cmd.exe invocation must be skipped as a unit.
            if parts and is_runner(parts[0]):
                parts = parts[1:]
            elif '%command%' in parts:
                parts = parts[parts.index('%command%'):]
            else:
                parts = []

    # Find %command% position
    try:
        command_idx = parts.index('%command%')
        left_parts = parts[:command_idx]
        right_parts = parts[command_idx + 1:]
    except ValueError:
        # No %command% found - need to infer what these parts are
        # Separate env vars first, then check remaining tokens
        temp_left = []
        temp_right = []

        for part in parts:
            # Check if it's an env var, goes to left
            if is_env_assignment(part):
                temp_left.append(part)
                continue

            # Not an env var - check if it looks like a game arg
            if part.startswith('-') or part.startswith('+'):
                # Everything from here onwards is a game arg
                temp_right.append(part)
                # Add remaining parts to right as well
                idx = parts.index(part)
                temp_right.extend(parts[idx + 1:])
                break
            else:
                # Looks like a prefix command
                temp_left.append(part)

        left_parts = temp_left
        right_parts = temp_right

    # Separate env vars from prefix in left parts
    env_vars = {}
    prefix = []

    for index, part in enumerate(left_parts):
        # The argument of -c is an inline script (bash -c 'X=1; exec "$@"'),
        # not an assignment to hoist into the environment.
        is_inline_script = index > 0 and left_parts[index - 1] == '-c'
        if is_env_assignment(part) and not is_inline_script:
            key, value = part.split('=', 1)
            env_vars[key] = value
        else:
            prefix.append(part)

    # The OptiScaler catalog sets Wine's proxy override with a POSIX export.
    # Native Windows loads the proxy directly and cmd.exe would abort the chain.
    if WINDOWS and prefix[:3] == ['~/.dlor/run', 'dlor-optiscaler', 'install'] and prefix[-1] == '--':
        wine_export = ('export WINEDLLOVERRIDES="${WINEDLLOVERRIDES:+$WINEDLLOVERRIDES;}'
                       '${DLOR_OPTISCALER_PROXY:-dxgi}=n,b"')
        pre_commands = [cmd for cmd in pre_commands if cmd != wine_export]

    return {
        'env_vars': env_vars,
        'pre_commands': pre_commands,
        'prefix': prefix,
        'suffix': right_parts
    }


def get_environment_variable_merge_rules(settings):
    rules = {}
    merge_rules = settings.get(
        "environmentVariableMerges",
        settings.get("envVariableMerges", DEFAULT_ENVIRONMENT_VARIABLE_MERGES),
    )
    for rule in merge_rules:
        name = str(rule.get("name", "")).strip()
        delimiter = rule.get("delimiter")
        if not name or delimiter is None:
            continue
        rules[name.upper() if WINDOWS else name] = str(delimiter)
    return rules


def add_env_vars(env_var_values, merge_rules, env_vars):
    for key, value in env_vars.items():
        if WINDOWS:
            key = key.upper()
        if key in merge_rules:
            env_var_values.setdefault(key, []).append(value)
        else:
            env_var_values[key] = [value]


def finalize_env_vars(env_var_values, merge_rules):
    final_env_vars = {}
    for key, values in env_var_values.items():
        if key in merge_rules and len(values) > 1:
            final_env_vars[key] = merge_rules[key].join(values)
        elif values:
            final_env_vars[key] = values[-1]
    return final_env_vars


def merge_suffix_args(suffix_groups):
    """Merge suffix token groups around a shared first bare -- boundary."""
    before_separator = []
    after_separator = []
    has_separator = False

    for suffix in suffix_groups:
        try:
            separator_idx = suffix.index('--')
        except ValueError:
            before_separator.extend(suffix)
            continue

        before_separator.extend(suffix[:separator_idx])

        # Each group's first separator denotes the same shared boundary. Any
        # later separators in this group remain in the sliced arguments below.
        has_separator = True
        after_separator.extend(suffix[separator_idx + 1:])

    if not has_separator:
        return before_separator

    return before_separator + ['--'] + after_separator


def wrap_pre_commands(pre_commands, final_args):
    """Build a shell chain which replaces itself with the final executable."""
    if not pre_commands or not final_args:
        return final_args

    import shlex
    shell_command = ' && '.join([
        *pre_commands,
        f"exec {shlex.join(final_args)}",
    ])
    return ['/bin/sh', '-c', shell_command]


def get_shell_command_log_details(executable_args):
    """Extract readable debug details from the generated shell wrapper."""
    if (
        len(executable_args) != 3
        or executable_args[0] != '/bin/sh'
        or executable_args[1] != '-c'
    ):
        return None

    shell_commands = split_unquoted_and_chain(executable_args[2])
    if not shell_commands or not shell_commands[-1].startswith('exec '):
        return None

    final_args = split_command_args(shell_commands[-1][len('exec '):])
    if not final_args:
        return None

    return {
        'pre_commands': shell_commands[:-1],
        'final_args': final_args,
    }


class _Command(NamedTuple):
    env: dict
    setup: list
    prefixes: list
    override: Optional[list]
    suffix: list


def _compose_command(settings, appid, *, is_runner):
    """Compose the draft before environment changes or wrapper availability checks."""

    # Safely access settings structure
    if not settings or "profiles" not in settings or "launchOptions" not in settings:
        return _Command({}, [], [], None, [])

    profile = settings["profiles"].get(str(appid), {})
    profile_state = profile.get("state", {})
    profile_original_launch_options = profile.get("originalLaunchOptions", "")
    override_command = profile.get("overrideCommand", "")
    override = None
    if (
        profile.get("overrideCommandEnabled") is True
        and isinstance(override_command, str)
        and override_command.strip()
        and not (WINDOWS and is_windows_runner(override_command))
    ):
        override = split_command_args(override_command)
    is_non_steam_app = is_non_steam_appid(appid)

    # Collections for all launch option components
    environment_merge_rules = get_environment_variable_merge_rules(settings)
    all_env_var_values = {}
    all_pre_commands = []
    all_prefixes = []
    all_suffix_groups = []

    # Parse original launch options first
    if profile_original_launch_options:
        if is_non_steam_app:
            # Keep shortcut arguments together as a suffix group so tokens such
            # as Flatpak's @@u/@@ remain intact during separator merging.
            protected_original_args = split_command_args(profile_original_launch_options)
            if protected_original_args and not (WINDOWS and is_windows_runner(profile_original_launch_options)):
                all_suffix_groups.append(protected_original_args)
        else:
            parsed = parse_launch_option(profile_original_launch_options, is_runner=is_runner)
            # An original saved with DLO's own command in it would start DLO
            # again from itself, over and over, so the game never starts.
            parsed['prefix'] = [
                part for part in parsed['prefix'] if not is_runner(part)
            ]
            add_env_vars(all_env_var_values, environment_merge_rules, parsed['env_vars'])
            all_pre_commands.extend(parsed['pre_commands'])
            if parsed['prefix']:
                all_prefixes.append(parsed['prefix'])
            if parsed['suffix']:
                all_suffix_groups.append(parsed['suffix'])

    # Catalog-level control keys match launchOptionKey in the shared core.
    # Exclude hidden switches entirely, including their Off commands.
    hidden = set(settings.get("hiddenLaunchOptions", []))
    visible = [
        opt for opt in settings["launchOptions"]
        if ("value:" + str(opt["valueId"]) if opt.get("valueId") else "option:" + str(opt["id"])) not in hidden
    ]

    # Resolve selected option per valueId group.
    value_id_groups = {}
    for opt in visible:
        value_id = opt.get("valueId", "")
        if value_id:
            value_id_groups.setdefault(value_id, []).append(opt)

    selected_by_value_id = {}
    for value_id, siblings in value_id_groups.items():
        explicit_true = next((opt["id"] for opt in siblings if profile_state.get(opt["id"]) is True), None)
        if explicit_true is not None:
            selected_by_value_id[value_id] = explicit_true
            continue

        has_explicit_state = any(opt["id"] in profile_state for opt in siblings)
        if has_explicit_state:
            selected_by_value_id[value_id] = None
            continue

        global_selected = next((opt["id"] for opt in siblings if opt.get("enableGlobally", False)), None)
        if global_selected is not None:
            selected_by_value_id[value_id] = global_selected
            continue

        # Preset-imported controls have no implicit activation; field omission
        # preserves the fallback behavior of ordinary and existing settings.
        implicit = [
            opt for opt in siblings
            if not opt.get("requireExplicitSelection", False)
        ]
        fallback = next((opt["id"] for opt in implicit if opt.get("fallbackValue", False)), None)
        selected_by_value_id[value_id] = (
            fallback if fallback is not None
            else (implicit[0]["id"] if implicit else None)
        )

    # Parse each enabled launch option, collecting with priority for sorting
    launch_option_parts = []
    for opt in visible:
        opt_id = opt["id"]
        value_id = opt.get("valueId", "")
        enable_globally = opt.get("enableGlobally", False)
        priority = opt.get("priority", 0) or 0
        if value_id:
            is_enabled = selected_by_value_id.get(value_id) == opt_id
            # For valueId groups, only the selected option contributes commands.
            # Sibling options do not contribute off commands.
            raw_command = opt["on"] if is_enabled else ""
        else:
            is_enabled = profile_state.get(opt_id, enable_globally)
            # An untouched preset boolean must not run its off command either.
            if (
                opt.get("requireExplicitSelection", False)
                and not enable_globally
                and opt_id not in profile_state
            ):
                raw_command = ""
            else:
                raw_command = opt["on"] if is_enabled else opt["off"]

        if raw_command and raw_command.strip():
            parsed = parse_launch_option(raw_command, is_runner=is_runner)
            launch_option_parts.append((priority, parsed))

    # Sort by priority descending (higher priority = leftmost prefix command).
    # Python's sort is stable, so equal-priority options keep their original order.
    launch_option_parts.sort(key=lambda x: x[0], reverse=True)

    # Environment variables use last-value-wins semantics, so process them from
    # lowest to highest priority. The stable sort preserves the existing behavior
    # where a later option wins when priorities are equal.
    for priority, parsed in sorted(launch_option_parts, key=lambda x: x[0]):
        add_env_vars(all_env_var_values, environment_merge_rules, parsed['env_vars'])

    # Merge command parts in execution order.
    for priority, parsed in launch_option_parts:
        all_pre_commands.extend(parsed['pre_commands'])
        if parsed['prefix']:
            all_prefixes.append(parsed['prefix'])
        if parsed['suffix']:
            all_suffix_groups.append(parsed['suffix'])

    return _Command(finalize_env_vars(all_env_var_values, environment_merge_rules),
                    all_pre_commands, all_prefixes, override, merge_suffix_args(all_suffix_groups))


def _windows_recipe_script(executable, *, preview):
    wrapper = PureWindowsPath(executable)
    folder = PureWindowsPath(SETTINGS_FOLDER_PATH).parent / '.dlor'
    if wrapper.name.lower() in ('run', 'run.cmd') and (
        wrapper.parent == folder or (preview and wrapper.parent == PureWindowsPath('~/.dlor'))
    ):
        return folder / 'run.py'


def _prefix_args(prefix, *, preview, skipped_prefixes=None):
    # Show even unavailable wrappers in the draft. Only a launch expands user
    # paths, checks the executable and reports missing wrappers.
    args = prefix if preview else [os.path.expanduser(part) for part in prefix]
    script = _windows_recipe_script(args[0], preview=preview) if WINDOWS else None
    if script is not None:
        if preview or Path(script).is_file():
            python = (PureWindowsPath(SETTINGS_FOLDER_PATH) / 'python' / 'python.exe'
                      if preview else sys.executable)
            return [str(python), '-IB', str(script), *args[1:]]
    elif preview or shutil.which(args[0]) or os.path.isfile(args[0]):
        return args
    if skipped_prefixes is not None:
        skipped_prefixes.append(args)
    return []


def _preview_word(word, *, prefix=False):
    # Only the unknown Steam command gets a bare marker. A matching argument
    # inside an override (or after the marker) is literal data.
    if word == '%command%':
        return '"%command%"'
    if WINDOWS:
        import subprocess
        token = subprocess.list2cmdline([word])
        # Also quote literal operators, so e.g. an argument containing &&
        # doesn't look like a setup command. Escape trailing slashes as usual.
        if not token.startswith('"') and re.search(r"""[&|;<>^'"\r\n]|\\$""", word):
            token = '"' + token + '\\' * (len(word) - len(word.rstrip('\\'))) + '"'
        return token
    import shlex
    if prefix and word.startswith('~/'):
        return '~/' + shlex.quote(word[2:])
    return shlex.quote(word)


def preview_command(settings, appid: int) -> str:
    """Render the composed command without reading Steam, settings, or game arguments."""
    command = _compose_command(settings, appid, is_runner=_is_preview_runner)
    words = [f'{key}={_preview_word(value)}' if re.fullmatch(r'[\w.-]+', key)
             else _preview_word(f'{key}={value}') for key, value in command.env.items()]
    for prefix in command.prefixes:
        words.extend(_preview_word(arg, prefix=True) for arg in _prefix_args(prefix, preview=True))
    if command.override is None:
        words.append('%command%')
    else:
        words.extend(_preview_word(arg) for arg in command.override)
    words.extend(_preview_word(arg) for arg in command.suffix)
    return ' && '.join([*command.setup, ' '.join(words)])


def get_final_args_details(settings, appid, skipped_prefixes=None, pre_commands=None):
    command = _compose_command(settings, appid, is_runner=is_dlo_command)

    # On Windows pass a separate child environment so a failed override
    # cannot change the fallback command's environment.
    if not WINDOWS:
        os.environ.update(command.env)

    final_args = []
    for prefix in command.prefixes:
        final_args.extend(_prefix_args(prefix, preview=False, skipped_prefixes=skipped_prefixes))
    final_args.extend(sys.argv[1:] if command.override is None else command.override)
    final_args.extend(command.suffix)

    if WINDOWS:
        if pre_commands is not None:
            pre_commands.extend(command.setup)
        return final_args, command.env
    return wrap_pre_commands(command.setup, final_args), command.env


def get_final_args(settings, appid):
    final_args, _ = get_final_args_details(settings, appid)
    return final_args


def windows_shell(command, env):
    import subprocess
    cmd = os.path.join(os.environ['SystemRoot'], 'System32', 'cmd.exe')
    return subprocess.Popen(f'"{cmd}" /d /v:off /s /c "{command}"', executable=cmd, env=env)


def windows_spawn(argv, env):
    import subprocess
    if Path(argv[0]).suffix.lower() in ('.cmd', '.bat'):
        if not (os.path.isfile(argv[0]) or shutil.which(argv[0])):
            raise FileNotFoundError(argv[0])
        # Expand once inside quotes. Do not interpolate game arguments as
        # commands, or expand literal %NAME% sequences in them.
        env = env.copy()
        words = []
        for index, value in enumerate(argv):
            if any(char in value for char in '"\r\n'):
                raise ValueError('Unsafe batch argument')
            key = f'_DLO_ARG_{index}'
            # A wrapper forwarding %* to a native game needs two backslashes
            # per trailing backslash immediately before the closing quote.
            env[key] = value + '\\' * (len(value) - len(value.rstrip('\\')))
            words.append(f'"%{key}%"' if value else '""')
        return windows_shell(' '.join(words), env)
    return subprocess.Popen(argv, env=env)


def _after_windows_setup():
    from contextlib import closing
    from multiprocessing.shared_memory import SharedMemory

    name = os.environ.pop('_DLO_NEXT', None)
    if not name:
        return 1
    os.environ.pop('_DLO_PYTHON', None)
    os.environ.pop('_DLO_ENGINE', None)
    with closing(SharedMemory(name)) as handoff:
        # Windows rounds the attached view up to a page boundary.
        command = json.loads(bytes(handoff.buf[1:]).rstrip(b'\0'))
        try:
            child = windows_spawn(command, os.environ.copy())
        except (OSError, ValueError):
            # Only a failed spawn requests fallback. A setup failure or any
            # game exit status must never cause the parent to start a game.
            handoff.buf[0] = 1
            return 1
    return child.wait()


def launch_windows(args, executable_args, applied_env_vars, pre_commands):
    from contextlib import ExitStack

    original_env = os.environ.copy()
    env = {**original_env, **applied_env_vars}
    with ExitStack() as cleanup:
        try:
            if pre_commands:
                from multiprocessing.shared_memory import SharedMemory

                # Keep the original environment in this process. Only a short
                # name crosses cmd.exe, even for large argument lists. Windows
                # releases the mapping on last close, including failed setup.
                payload = json.dumps(executable_args).encode('ascii')
                handoff = SharedMemory('dlo-' + os.urandom(16).hex(), create=True, size=1 + len(payload))
                cleanup.callback(handoff.close)
                handoff.buf[0] = 0
                handoff.buf[1:] = payload
                env['_DLO_NEXT'] = handoff.name
                env['_DLO_PYTHON'] = sys.executable
                env['_DLO_ENGINE'] = os.path.abspath(__file__)
                resume = '"%_DLO_PYTHON%" -IB "%_DLO_ENGINE%" --after-setup'
                child = windows_shell(' && '.join([*pre_commands, resume]), env)
            else:
                child = windows_spawn(executable_args, env)
        except (OSError, ValueError):
            if not pre_commands and executable_args == args and env == original_env:
                raise
        else:
            # Never retry an error waiting for an already started game.
            status = child.wait()
            if not pre_commands or not handoff.buf[0]:
                return status
    return windows_spawn(args, original_env).wait()


def write_logs(appid, args, executable_args, applied_env_vars, skipped_prefixes, pre_commands):
    log_path = Path(LOG_FILE)
    checked_path(log_path.parent, directory=True)
    checked_path(log_path)
    log_path.parent.mkdir(parents=True, exist_ok=True)

    with open(LOG_FILE, "w", encoding="utf-8") as f:
        f.write("=== CURRENT LAUNCH ===\n")
        f.write(f"Timestamp: {datetime.datetime.now().isoformat()}\n")
        f.write(f"AppID: {appid}\n")
        f.write("\n")

        f.write("[Original Args]\n")
        for i, arg in enumerate(args):
            f.write(f"{i:02d}: {arg}\n")
        f.write("\n")

        shell_log_details = get_shell_command_log_details(
            executable_args
        )
        if pre_commands:
            shell_log_details = {'pre_commands': pre_commands, 'final_args': executable_args}
        if shell_log_details:
            f.write("[Pre-launch Shell Commands]\n")
            for i, command in enumerate(
                shell_log_details['pre_commands']
            ):
                f.write(f"{i:02d}: {command}\n")
            f.write("\n")

            f.write("[Final Command Args]\n")
            for i, arg in enumerate(shell_log_details['final_args']):
                f.write(f"{i:02d}: {arg}\n")
            f.write("\n")

        f.write("[Final Executable Args]\n")
        for i, arg in enumerate(executable_args):
            f.write(f"{i:02d}: {arg}\n")
        f.write("\n")

        if skipped_prefixes:
            f.write("[Skipped Wrappers (command not found)]\n")
            for i, prefix in enumerate(skipped_prefixes):
                f.write(f"{i:02d}: {' '.join(prefix)}\n")
            f.write("\n")

        f.write("[Applied Environment Variables]\n")
        if applied_env_vars:
            for key in sorted(applied_env_vars.keys()):
                f.write(f"{key}={applied_env_vars[key]}\n")
        else:
            f.write("(none)\n")
        f.write("\n")

        f.write("=== END CURRENT LAUNCH ===\n")


def main():
    args = sys.argv[1:]
    if not args:
        return 1
    if WINDOWS and args == ['--after-setup']:
        return _after_windows_setup()

    appid = None
    skipped_prefixes = []
    pre_commands = []
    try:
        appid = get_steam_appid()
        settings = get_settings() if appid or not WINDOWS else None
        executable_args, applied_env_vars = get_final_args_details(
            settings, appid, skipped_prefixes, pre_commands
        )
    except Exception:
        # Invalid settings or unavailable launch context: keep Steam's command.
        executable_args, applied_env_vars = args, {}
        skipped_prefixes, pre_commands = [], []

    try:
        write_logs(appid, args, executable_args, applied_env_vars, skipped_prefixes, pre_commands)
    except Exception:
        # Logging must never block the game.
        pass

    if WINDOWS:
        return launch_windows(args, executable_args, applied_env_vars, pre_commands)

    try:
        if executable_args:
            os.execvpe(executable_args[0], executable_args, os.environ)
    except Exception:
        pass
    os.execvpe(args[0], args, os.environ)


if __name__ == "__main__":
    code = main()
    # Windows process statuses are DWORDs, sys.exit expects a signed int.
    sys.exit(code - 2**32 if code >= 2**31 else code)
