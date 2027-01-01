#!/usr/bin/env python3
"""
Test script to verify launch option parsing behavior.
Run with: python test_launch_options.py
"""

import sys
import os

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

# Add current directory to path to import run.py
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from unittest.mock import patch
from run import (
    get_environment_variable_merge_rules,
    get_final_args_details,
    get_shell_command_log_details,
    is_non_steam_appid,
    parse_launch_option,
    preview_command,
)

def test_case(name, raw_command, expected=None):
    print(f"\n{'='*60}")
    print(f"Test: {name}")
    print(f"{'='*60}")
    print(f"Input: {raw_command}")
    print()

    result = parse_launch_option(raw_command)

    print(f"Env vars: {result['env_vars']}")
    print(f"Pre-run:  {result['pre_commands']}")
    print(f"Prefix:   {result['prefix']}")
    print(f"Suffix:   {result['suffix']}")

    if expected:
        print(f"\nExpected:")
        print(f"Env vars: {expected.get('env_vars', {})}")
        print(f"Pre-run:  {expected.get('pre_commands', [])}")
        print(f"Prefix:   {expected.get('prefix', [])}")
        print(f"Suffix:   {expected.get('suffix', [])}")

        matches = (
            result['env_vars'] == expected.get('env_vars', {}) and
            result['pre_commands'] == expected.get('pre_commands', []) and
            result['prefix'] == expected.get('prefix', []) and
            result['suffix'] == expected.get('suffix', [])
        )
        print(f"\n✓ PASS" if matches else "\n✗ FAIL")

    return result

if __name__ == "__main__":
    print("Launch Option Parser Tests")
    print("="*60)

    # Test 1: Simple env var
    test_case(
        "Simple environment variable",
        "SteamDeck=1 %command%",
        {
            'env_vars': {'SteamDeck': '1'},
            'prefix': [],
            'suffix': []
        }
    )

    # Test 2: Env var with prefix
    test_case(
        "Env var with prefix",
        "PROTON_NO_ESYNC=1 MANGOHUD_DLSYM=1 ~/lsfg mangohud %command%",
        {
            'env_vars': {'PROTON_NO_ESYNC': '1', 'MANGOHUD_DLSYM': '1'},
            'prefix': ['~/lsfg', 'mangohud'],
            'suffix': []
        }
    )

    # Test 3: Complex launch option
    test_case(
        "Complex launch option with args on both sides",
        "MANGOHUD=1 gamemoderun gamescope -w 1280 -h 720 -W 1920 -H 1080 -f --mangoapp -- %command% -novid -console +fps_max 60",
        {
            'env_vars': {'MANGOHUD': '1'},
            'prefix': ['gamemoderun', 'gamescope', '-w', '1280', '-h', '720', '-W', '1920', '-H', '1080', '-f', '--mangoapp', '--'],
            'suffix': ['-novid', '-console', '+fps_max', '60']
        }
    )

    # Test 4: Just prefix
    test_case(
        "Just prefix command",
        "mangohud %command%",
        {
            'env_vars': {},
            'prefix': ['mangohud'],
            'suffix': []
        }
    )

    # Test 5: Just suffix
    test_case(
        "Just suffix args",
        "%command% -novid -console",
        {
            'env_vars': {},
            'prefix': [],
            'suffix': ['-novid', '-console']
        }
    )

    # Test 6: No %command% - prefix only
    test_case(
        "Prefix only (no %command%)",
        "mangohud",
        {
            'env_vars': {},
            'prefix': ['mangohud'],
            'suffix': []
        }
    )

    # Test 7: No %command% - env vars only
    test_case(
        "Env vars only (no %command%)",
        "PROTON_NO_ESYNC=1 DXVK_ASYNC=1",
        {
            'env_vars': {'PROTON_NO_ESYNC': '1', 'DXVK_ASYNC': '1'},
            'prefix': [],
            'suffix': []
        }
    )

    # Test 8: No %command% - args only
    test_case(
        "Args only (no %command%)",
        "-novid -console +fps_max 60",
        {
            'env_vars': {},
            'prefix': [],
            'suffix': ['-novid', '-console', '+fps_max', '60']
        }
    )

    # Test 9: No %command% - env + args
    test_case(
        "Env + args (no %command%)",
        "DXVK_HUD=fps -novid -console",
        {
            'env_vars': {'DXVK_HUD': 'fps'},
            'prefix': [],
            'suffix': ['-novid', '-console']
        }
    )

    # Test 10: No %command% - env + prefix
    test_case(
        "Env + prefix (no %command%)",
        "MANGOHUD=1 mangohud",
        {
            'env_vars': {'MANGOHUD': '1'},
            'prefix': ['mangohud'],
            'suffix': []
        }
    )

    # Test 11: No %command% - complex (env + prefix + args)
    test_case(
        "Complex without %command% (env + prefix + args)",
        "MANGOHUD=1 mangohud -novid -console",
        {
            'env_vars': {'MANGOHUD': '1'},
            'prefix': ['mangohud'],
            'suffix': ['-novid', '-console']
        }
    )

    # Test 12: Multiple env vars with %command%
    test_case(
        "Multiple environment variables",
        "PROTON_NO_ESYNC=1 DXVK_ASYNC=1 RADV_PERFTEST=aco %command%",
        {
            'env_vars': {'PROTON_NO_ESYNC': '1', 'DXVK_ASYNC': '1', 'RADV_PERFTEST': 'aco'},
            'prefix': [],
            'suffix': []
        }
    )

    # Test 13: Quoted values
    test_case(
        "Quoted values in env vars",
        'MESA_LOADER_DRIVER_OVERRIDE="zink" %command% -fullscreen',
        {
            'env_vars': {'MESA_LOADER_DRIVER_OVERRIDE': 'zink'},
            'prefix': [],
            'suffix': ['-fullscreen']
        }
    )

    # Test 14: Path with = should be treated as prefix
    test_case(
        "Path with = sign",
        "/path/to/script=value something %command%",
        {
            'env_vars': {},
            'prefix': ['/path/to/script=value', 'something'],
            'suffix': []
        }
    )

    # Test 15: Args with = in them
    test_case(
        "Args with = (like --config=value)",
        "-novid --config=myconfig.cfg -console",
        {
            'env_vars': {},
            'prefix': [],
            'suffix': ['-novid', '--config=myconfig.cfg', '-console']
        }
    )

    # Test 16: Multiple prefixes without args
    test_case(
        "Multiple prefix commands",
        "gamemoderun mangohud",
        {
            'env_vars': {},
            'prefix': ['gamemoderun', 'mangohud'],
            'suffix': []
        }
    )

    # Test 17: Empty value env var
    test_case(
        "Env var with empty value",
        "EMPTY_VAR= %command%",
        {
            'env_vars': {'EMPTY_VAR': ''},
            'prefix': [],
            'suffix': []
        }
    )

    # Test 18: Only %command%
    test_case(
        "Only %command% (empty launch option)",
        "%command%",
        {
            'env_vars': {},
            'prefix': [],
            'suffix': []
        }
    )

    # Test 19: Args with negative numbers
    test_case(
        "Args with negative numbers",
        "-width -1920 -height -1080",
        {
            'env_vars': {},
            'prefix': [],
            'suffix': ['-width', '-1920', '-height', '-1080']
        }
    )

    # Test 20: Mixed -- in args
    test_case(
        "Args with -- separator",
        "%command% -novid -- -console",
        {
            'env_vars': {},
            'prefix': [],
            'suffix': ['-novid', '--', '-console']
        }
    )

    # Test 21: Env + multiple prefixes + args
    test_case(
        "Complex: env + multiple prefixes + args",
        "DXVK_HUD=fps MANGOHUD=1 gamemoderun mangohud -novid +fps_max 144",
        {
            'env_vars': {'DXVK_HUD': 'fps', 'MANGOHUD': '1'},
            'prefix': ['gamemoderun', 'mangohud'],
            'suffix': ['-novid', '+fps_max', '144']
        }
    )

    # Test 22: Wine with complex WINEDLLOVERRIDES, tilde prefix, and suffix args
    test_case(
        "Wine WINEDLLOVERRIDES with semicolons, tilde prefix, and suffix",
        'ENABLE_VKBASALT=1 WINEDLLOVERRIDES="ScriptHook=n,b;dinput8=n,b;AdvancedHook=n,b" ~/lsfg %command% -norestrictions -nomemrestrict -availablevidmem 6144 -width 1280 -height 800 -refreshrate 60',
        {
            'env_vars': {'ENABLE_VKBASALT': '1', 'WINEDLLOVERRIDES': 'ScriptHook=n,b;dinput8=n,b;AdvancedHook=n,b'},
            'prefix': ['~/lsfg'],
            'suffix': ['-norestrictions', '-nomemrestrict', '-availablevidmem', '6144', '-width', '1280', '-height', '800', '-refreshrate', '60']
        }
    )

    # Test 23: Pre-launch shell command
    test_case(
        "Command chained before %command%",
        'sed -i \'s/value="[^"]*"/value="0"/\' "$HOME/settings.xml" && %command%',
        {
            'env_vars': {},
            'pre_commands': [
                'sed -i \'s/value="[^"]*"/value="0"/\' "$HOME/settings.xml"'
            ],
            'prefix': [],
            'suffix': []
        }
    )

    # Test 24: Quoted && remains part of the pre-launch command
    quoted_chain = parse_launch_option(
        "printf '%s' 'ready && waiting' && %command%"
    )
    assert quoted_chain['pre_commands'] == [
        "printf '%s' 'ready && waiting'"
    ]

    # Test 25: Assignments inside an inline wrapper script are not env vars
    inline_assignment = parse_launch_option(
        "bash -c 'X=1; exec \"$@\"' -- %command%"
    )
    assert inline_assignment['env_vars'] == {}
    assert inline_assignment['prefix'] == [
        'bash', '-c', 'X=1; exec "$@"', '--'
    ]

    # Test 26: Assignments after a wrapper are still hoisted, as before
    wrapper_args = parse_launch_option("FOO=1 gamemoderun BAR=2 %command%")
    assert wrapper_args['env_vars'] == {'FOO': '1', 'BAR': '2'}
    assert wrapper_args['prefix'] == ['gamemoderun']

    # Test 27: Names the shell rejects stay env vars (recipes use them via env)
    env_wrapper = parse_launch_option(
        'env OptiScaler_V-Sync_SyncInterval="1" %command%'
    )
    assert env_wrapper['env_vars'] == {'OptiScaler_V-Sync_SyncInterval': '1'}
    assert env_wrapper['prefix'] == ['env']

    # Test 28: An empty name is not an env var (os.environ would reject it)
    empty_name = parse_launch_option('=oops %command%')
    assert empty_name['env_vars'] == {}

    # =========================================================
    # Priority ordering tests
    # =========================================================
    print("\n" + "="*60)
    print("Priority Ordering Tests")
    print("="*60)

    # Helper to build mock settings for priority tests
    OMIT_ENVIRONMENT_VARIABLE_MERGES = object()

    def make_settings(
        launch_options,
        appid="123",
        state=None,
        environment_variable_merges=OMIT_ENVIRONMENT_VARIABLE_MERGES,
        original_launch_options="",
        override_command_enabled=False,
        override_command="",
    ):
        settings = {
            "profiles": {
                str(appid): {
                    "state": state or {},
                    "originalLaunchOptions": original_launch_options,
                    "overrideCommandEnabled": override_command_enabled,
                    "overrideCommand": override_command,
                }
            },
            "launchOptions": launch_options,
        }
        if environment_variable_merges is not OMIT_ENVIRONMENT_VARIABLE_MERGES:
            settings["environmentVariableMerges"] = environment_variable_merges or []
        return settings

    def make_opt(opt_id, on, priority=0):
        return {
            "id": opt_id,
            "name": opt_id,
            "on": on,
            "off": "",
            "enableGlobally": True,
            "group": "",
            "valueId": "",
            "valueName": "",
            "fallbackValue": False,
            "priority": priority,
        }

    # Save and override sys.argv for tests, mock shutil.which so prefix
    # executables aren't skipped due to not existing on this machine.
    original_argv = sys.argv
    sys.argv = ["run.py", "/path/to/game"]

    # Preview is symbolic. It must not probe typed paths, execute setup,
    # read launch context or change the launcher's environment.
    wine = 'export WINEDLLOVERRIDES="${WINEDLLOVERRIDES:+$WINEDLLOVERRIDES;}${DLOR_OPTISCALER_PROXY:-dxgi}=n,b"'
    recipe = '~/.dlor/run dlor-optiscaler install 4140422d027c98711faff5ebb82868ca72dcb149 -- %command%'
    draft = make_settings([
        make_opt("recipe", f'{wine} && SteamDeck=0 {recipe}'),
        make_opt("proxy", 'OptiScaler_V-Sync_X="two words" %command% -name "a b"'),
        make_opt("alternate", 'steamdeck=1'),
    ], original_launch_options="~/.dlo/run ~/missing %command% -old")
    with patch("run.os.path.expanduser", side_effect=AssertionError), \
            patch("run.os.path.realpath", side_effect=AssertionError), \
            patch("run.os.path.isfile", side_effect=AssertionError), \
            patch("run.shutil.which", side_effect=AssertionError), \
            patch("run.wrap_pre_commands", side_effect=AssertionError), \
            patch("run.get_settings", side_effect=AssertionError), \
            patch("run.write_logs", side_effect=AssertionError), \
            patch("run.os.environ", None), patch("sys.argv", None):
        assert preview_command(draft, 123) == (
            f"{wine} && SteamDeck=0 OptiScaler_V-Sync_X='two words' steamdeck=1 "
            f"~/missing {recipe} -old -name 'a b'"
        )

    with patch("run.shutil.which", return_value="/usr/bin/fake"):

        # Test A: Higher priority prefix comes first (leftmost)
        print(f"\n{'='*60}")
        print("Test: Priority ordering - higher priority runs first")
        print(f"{'='*60}")
        settings_a = make_settings([
            make_opt("a", "mangohud %command%", priority=0),
            make_opt("b", "gamescope %command%", priority=10),
        ])
        final_args_a, _ = get_final_args_details(settings_a, "123")
        # gamescope (priority 10) should be before mangohud (priority 0)
        expected_a = ["gamescope", "mangohud", "/path/to/game"]
        match_a = final_args_a == expected_a
        print(f"Result:   {final_args_a}")
        print(f"Expected: {expected_a}")
        print(f"\n{'✓ PASS' if match_a else '✗ FAIL'}")

        # Test B: Stable sort - equal priorities keep original order
        print(f"\n{'='*60}")
        print("Test: Stable sort - equal priorities keep original array order")
        print(f"{'='*60}")
        settings_b = make_settings([
            make_opt("a", "first %command%", priority=0),
            make_opt("b", "middle %command%", priority=5),
            make_opt("c", "last %command%", priority=0),
        ])
        final_args_b, _ = get_final_args_details(settings_b, "123")
        # middle (priority 5) first, then first and last keep their relative order
        expected_b = ["middle", "first", "last", "/path/to/game"]
        match_b = final_args_b == expected_b
        print(f"Result:   {final_args_b}")
        print(f"Expected: {expected_b}")
        print(f"\n{'✓ PASS' if match_b else '✗ FAIL'}")

        # Test C: All default priority (0) preserves original order
        print(f"\n{'='*60}")
        print("Test: Default priority preserves original array order")
        print(f"{'='*60}")
        settings_c = make_settings([
            make_opt("a", "alpha %command%"),
            make_opt("b", "beta %command%"),
            make_opt("c", "gamma %command%"),
        ])
        final_args_c, _ = get_final_args_details(settings_c, "123")
        expected_c = ["alpha", "beta", "gamma", "/path/to/game"]
        match_c = final_args_c == expected_c
        print(f"Result:   {final_args_c}")
        print(f"Expected: {expected_c}")
        print(f"\n{'✓ PASS' if match_c else '✗ FAIL'}")

        # Test D: Missing/undefined priority treated as 0
        print(f"\n{'='*60}")
        print("Test: Missing priority treated as 0")
        print(f"{'='*60}")
        opt_no_priority = {
            "id": "x",
            "name": "x",
            "on": "tool_x %command%",
            "off": "",
            "enableGlobally": True,
            "group": "",
            "valueId": "",
            "valueName": "",
            "fallbackValue": False,
            # no "priority" key at all
        }
        settings_d = make_settings([
            opt_no_priority,
            make_opt("y", "tool_y %command%", priority=1),
        ])
        final_args_d, _ = get_final_args_details(settings_d, "123")
        # tool_y (priority 1) should be before tool_x (no priority = 0)
        expected_d = ["tool_y", "tool_x", "/path/to/game"]
        match_d = final_args_d == expected_d
        print(f"Result:   {final_args_d}")
        print(f"Expected: {expected_d}")
        print(f"\n{'✓ PASS' if match_d else '✗ FAIL'}")

        # Test D2: Higher priority environment variables override lower priority
        print(f"\n{'='*60}")
        print("Test: Higher priority environment variable wins")
        print(f"{'='*60}")
        settings_d2 = make_settings([
            make_opt("low", "CUSTOM_ENV=low low-wrapper %command%", priority=0),
            make_opt("high", "CUSTOM_ENV=high high-wrapper %command%", priority=10),
        ], environment_variable_merges=[])
        final_args_d2, env_vars_d2 = get_final_args_details(settings_d2, "123")
        expected_args_d2 = ["high-wrapper", "low-wrapper", "/path/to/game"]
        expected_env_d2 = {"CUSTOM_ENV": "high"}
        match_d2 = final_args_d2 == expected_args_d2 and env_vars_d2 == expected_env_d2
        print(f"Args:     {final_args_d2}")
        print(f"Expected: {expected_args_d2}")
        print(f"Env:      {env_vars_d2}")
        print(f"Expected: {expected_env_d2}")
        print(f"\n{'PASS' if match_d2 else 'FAIL'}")
        assert match_d2

        # Test E: Merge configured env var values with a semicolon delimiter
        print(f"\n{'='*60}")
        print("Test: Environment variable merge - WINEDLLOVERRIDES uses semicolon")
        print(f"{'='*60}")
        settings_e = make_settings(
            [
                make_opt("wine-a", 'WINEDLLOVERRIDES="dinput8=n,b"', priority=0),
                make_opt("wine-b", 'WINEDLLOVERRIDES="dxgi=n,b"', priority=0),
            ],
            environment_variable_merges=[
                {
                    "id": "winedlloverrides",
                    "name": "WINEDLLOVERRIDES",
                    "delimiter": ";",
                }
            ],
        )
        _, env_vars_e = get_final_args_details(settings_e, "123")
        expected_e = {"WINEDLLOVERRIDES": "dinput8=n,b;dxgi=n,b"}
        match_e = env_vars_e == expected_e
        print(f"Result:   {env_vars_e}")
        print(f"Expected: {expected_e}")
        print(f"\n{'PASS' if match_e else 'FAIL'}")

        # Test F: Merge configured env var values with a comma delimiter
        print(f"\n{'='*60}")
        print("Test: Environment variable merge - MANGOHUD_CONFIG uses comma")
        print(f"{'='*60}")
        settings_f = make_settings(
            [
                make_opt("mango-a", 'MANGOHUD_CONFIG="cpu_temp,gpu_temp"', priority=0),
                make_opt(
                    "mango-b",
                    'MANGOHUD_CONFIG="position=top-right,height=500,font_size=32"',
                    priority=0,
                ),
            ],
            environment_variable_merges=[
                {
                    "id": "mangohud-config",
                    "name": "MANGOHUD_CONFIG",
                    "delimiter": ",",
                }
            ],
        )
        _, env_vars_f = get_final_args_details(settings_f, "123")
        expected_f = {
            "MANGOHUD_CONFIG": "cpu_temp,gpu_temp,position=top-right,height=500,font_size=32"
        }
        match_f = env_vars_f == expected_f
        print(f"Result:   {env_vars_f}")
        print(f"Expected: {expected_f}")
        print(f"\n{'PASS' if match_f else 'FAIL'}")

        # Test G: Without a merge rule, repeated env vars keep last-value-wins behavior
        print(f"\n{'='*60}")
        print("Test: Environment variable merge - unconfigured variables still replace")
        print(f"{'='*60}")
        settings_g = make_settings(
            [
                make_opt("custom-a", "CUSTOM_ENV=fps", priority=0),
                make_opt("custom-b", "CUSTOM_ENV=compiler", priority=0),
            ],
            environment_variable_merges=[],
        )
        _, env_vars_g = get_final_args_details(settings_g, "123")
        expected_g = {"CUSTOM_ENV": "compiler"}
        match_g = env_vars_g == expected_g
        print(f"Result:   {env_vars_g}")
        print(f"Expected: {expected_g}")
        print(f"\n{'PASS' if match_g else 'FAIL'}")

        # Test H: Original launch options participate in configured env var merges
        print(f"\n{'='*60}")
        print("Test: Environment variable merge - original launch options merge first")
        print(f"{'='*60}")
        settings_h = make_settings(
            [
                make_opt("wine-a", 'WINEDLLOVERRIDES="dxgi=n,b"', priority=0),
            ],
            original_launch_options='WINEDLLOVERRIDES="dinput8=n,b"',
            environment_variable_merges=[
                {
                    "id": "winedlloverrides",
                    "name": "WINEDLLOVERRIDES",
                    "delimiter": ";",
                }
            ],
        )
        _, env_vars_h = get_final_args_details(settings_h, "123")
        expected_h = {"WINEDLLOVERRIDES": "dinput8=n,b;dxgi=n,b"}
        match_h = env_vars_h == expected_h
        print(f"Result:   {env_vars_h}")
        print(f"Expected: {expected_h}")
        print(f"\n{'PASS' if match_h else 'FAIL'}")

        # Test H2: Non-Steam app ids protect original launch options as args
        print(f"\n{'='*60}")
        print("Test: Non-Steam app original launch options stay protected")
        print(f"{'='*60}")
        non_steam_appid = "3221225472"
        settings_h2 = make_settings(
            [
                make_opt("wine-a", 'WINEDLLOVERRIDES="dxgi=n,b"', priority=0),
            ],
            appid=non_steam_appid,
            original_launch_options='WINEDLLOVERRIDES="dinput8=n,b"',
            environment_variable_merges=[
                {
                    "id": "winedlloverrides",
                    "name": "WINEDLLOVERRIDES",
                    "delimiter": ";",
                }
            ],
        )
        final_args_h2, env_vars_h2 = get_final_args_details(
            settings_h2,
            non_steam_appid,
        )
        expected_args_h2 = ["/path/to/game", "WINEDLLOVERRIDES=dinput8=n,b"]
        expected_env_h2 = {"WINEDLLOVERRIDES": "dxgi=n,b"}
        match_h2 = final_args_h2 == expected_args_h2 and env_vars_h2 == expected_env_h2
        print(f"Args:     {final_args_h2}")
        print(f"Expected: {expected_args_h2}")
        print(f"Env:      {env_vars_h2}")
        print(f"Expected: {expected_env_h2}")
        print(f"\n{'PASS' if match_h2 else 'FAIL'}")

        # Test H3: App id range detection
        print(f"\n{'='*60}")
        print("Test: App id range detection")
        print(f"{'='*60}")
        detection_cases = [
            ("123", False),
            ("2147483647", False),
            ("2147483648", True),
            ("3221225472", True),
            ("-1073741824", True),
            (None, False),
        ]
        detection_results = [
            (appid, is_non_steam_appid(appid), expected)
            for appid, expected in detection_cases
        ]
        match_h3 = all(actual == expected for _, actual, expected in detection_results)
        for appid, actual, expected in detection_results:
            print(f"{appid}: {actual} (expected {expected})")
        print(f"\n{'PASS' if match_h3 else 'FAIL'}")

        # Test H4: Merge ordinary suffix args before a shared -- separator
        print(f"\n{'='*60}")
        print("Test: Suffix separator stays after ordinary command args")
        print(f"{'='*60}")
        settings_h4 = make_settings([
            make_opt(
                "fullscreen",
                "gamescope -f -W 1280 -H 800 -- %command% -- --fullscreen",
            ),
            make_opt("portal-args", "-novid +cl_showfps 3"),
        ])
        final_args_h4, _ = get_final_args_details(settings_h4, "123")
        expected_args_h4 = [
            "gamescope",
            "-f",
            "-W",
            "1280",
            "-H",
            "800",
            "--",
            "/path/to/game",
            "-novid",
            "+cl_showfps",
            "3",
            "--",
            "--fullscreen",
        ]
        match_h4 = final_args_h4 == expected_args_h4
        print(f"Result:   {final_args_h4}")
        print(f"Expected: {expected_args_h4}")
        print(f"\n{'PASS' if match_h4 else 'FAIL'}")
        assert match_h4

        # Test H5: Non-Steam original args participate in separator merging
        print(f"\n{'='*60}")
        print("Test: Non-Steam suffix args merge around original separator")
        print(f"{'='*60}")
        settings_h5 = make_settings(
            [make_opt("portal-args", "-novid +cl_showfps 3")],
            appid=non_steam_appid,
            original_launch_options="--commandArg -- --fullscreen",
        )
        final_args_h5, _ = get_final_args_details(settings_h5, non_steam_appid)
        expected_args_h5 = [
            "/path/to/game",
            "--commandArg",
            "-novid",
            "+cl_showfps",
            "3",
            "--",
            "--fullscreen",
        ]
        match_h5 = final_args_h5 == expected_args_h5
        print(f"Result:   {final_args_h5}")
        print(f"Expected: {expected_args_h5}")
        print(f"\n{'PASS' if match_h5 else 'FAIL'}")
        assert match_h5
        assert preview_command(settings_h5, int(non_steam_appid)) == (
            "%command% --commandArg -novid +cl_showfps 3 -- --fullscreen"
        )

        # Test H6: First -- from each suffix group shares one boundary
        print(f"\n{'='*60}")
        print("Test: Multiple suffix separators merge into one boundary")
        print(f"{'='*60}")
        settings_h6 = make_settings([
            make_opt("gamescope", "gamescope -f -- %command%"),
            make_opt("portal-args", "-novid +cl_showfps 3"),
            make_opt("output-args", "-- -o -p"),
            make_opt("fullscreen", "%command% -- --fullscreen"),
        ])
        final_args_h6, _ = get_final_args_details(settings_h6, "123")
        expected_args_h6 = [
            "gamescope",
            "-f",
            "--",
            "/path/to/game",
            "-novid",
            "+cl_showfps",
            "3",
            "--",
            "-o",
            "-p",
            "--fullscreen",
        ]
        match_h6 = final_args_h6 == expected_args_h6
        print(f"Result:   {final_args_h6}")
        print(f"Expected: {expected_args_h6}")
        print(f"\n{'PASS' if match_h6 else 'FAIL'}")
        assert match_h6

        # Test H7: A later -- within one group remains a literal argument
        print(f"\n{'='*60}")
        print("Test: Additional separator within one suffix group is preserved")
        print(f"{'='*60}")
        settings_h7 = make_settings([
            make_opt("nested-args", "%command% -- -o -- -p"),
        ])
        final_args_h7, _ = get_final_args_details(settings_h7, "123")
        expected_args_h7 = ["/path/to/game", "--", "-o", "--", "-p"]
        match_h7 = final_args_h7 == expected_args_h7
        print(f"Result:   {final_args_h7}")
        print(f"Expected: {expected_args_h7}")
        print(f"\n{'PASS' if match_h7 else 'FAIL'}")
        assert match_h7

        # Test H8: Multiple pre-launch commands preserve priority and -- scope
        print(f"\n{'='*60}")
        print("Test: Pre-launch && chains merge in priority order")
        print(f"{'='*60}")
        settings_h8 = make_settings([
            make_opt(
                "low",
                "prepare-low --alpha && gamescope -- %command% -- --fullscreen",
                priority=0,
            ),
            make_opt(
                "high",
                "prepare-high && verify-high --check && mangohud %command%",
                priority=10,
            ),
        ])
        final_args_h8, _ = get_final_args_details(settings_h8, "123")
        expected_args_h8 = [
            "/bin/sh",
            "-c",
            "prepare-high && verify-high --check && prepare-low --alpha "
            "&& exec mangohud gamescope -- /path/to/game -- --fullscreen",
        ]
        match_h8 = final_args_h8 == expected_args_h8
        print(f"Result:   {final_args_h8}")
        print(f"Expected: {expected_args_h8}")
        print(f"\n{'PASS' if match_h8 else 'FAIL'}")
        assert match_h8

        shell_log_details_h8 = get_shell_command_log_details(final_args_h8)
        expected_shell_log_details_h8 = {
            "pre_commands": [
                "prepare-high",
                "verify-high --check",
                "prepare-low --alpha",
            ],
            "final_args": [
                "mangohud",
                "gamescope",
                "--",
                "/path/to/game",
                "--",
                "--fullscreen",
            ],
        }
        assert shell_log_details_h8 == expected_shell_log_details_h8
        assert preview_command(settings_h8, 123) == (
            "prepare-high && verify-high --check && prepare-low --alpha "
            "&& mangohud gamescope -- %command% -- --fullscreen"
        )
        assert get_shell_command_log_details(["/path/to/game"]) is None

        # Test H9: Raw quoting and expansions survive shell-chain construction
        print(f"\n{'='*60}")
        print("Test: Pre-launch command preserves shell quoting")
        print(f"{'='*60}")
        issue_command = (
            "sed -i 's/<ResScalingType value=\"[^\"]*\"/"
            "<ResScalingType value=\"0\"/' "
            '"$HOME/settings.xml" && %command%'
        )
        settings_h9 = make_settings([make_opt("issue-86", issue_command)])
        final_args_h9, _ = get_final_args_details(settings_h9, "123")
        expected_args_h9 = [
            "/bin/sh",
            "-c",
            issue_command.rsplit(" && ", 1)[0] + " && exec /path/to/game",
        ]
        match_h9 = final_args_h9 == expected_args_h9
        print(f"Result:   {final_args_h9}")
        print(f"Expected: {expected_args_h9}")
        print(f"\n{'PASS' if match_h9 else 'FAIL'}")
        assert match_h9
        assert preview_command(settings_h9, 123) == issue_command

        # Test H10: Override command replaces the base command only when enabled and set
        print(f"\n{'='*60}")
        print("Test: Command override requires both the toggle and a value")
        print(f"{'='*60}")
        enabled_override = make_settings(
            [make_opt("wrapper", "mangohud %command% --fullscreen")],
            override_command_enabled=True,
            override_command='"/alternate path/game" --custom',
        )
        disabled_override = make_settings(
            [],
            override_command_enabled=False,
            override_command="/alternate/game",
        )
        empty_override = make_settings(
            [],
            override_command_enabled=True,
            override_command="   ",
        )
        enabled_args, _ = get_final_args_details(enabled_override, "123")
        disabled_args, _ = get_final_args_details(disabled_override, "123")
        empty_args, _ = get_final_args_details(empty_override, "123")
        expected_enabled_args = [
            "mangohud",
            "/alternate path/game",
            "--custom",
            "--fullscreen",
        ]
        expected_original_args = ["/path/to/game"]
        match_h8 = (
            enabled_args == expected_enabled_args
            and disabled_args == expected_original_args
            and empty_args == expected_original_args
        )
        print(f"Enabled:  {enabled_args}")
        print(f"Disabled: {disabled_args}")
        print(f"Empty:    {empty_args}")
        print(f"\n{'PASS' if match_h8 else 'FAIL'}")
        assert match_h8
        assert preview_command(enabled_override, 123) == "mangohud '/alternate path/game' --custom --fullscreen"
        assert preview_command(disabled_override, 123) == "%command%"
        assert preview_command(empty_override, 123) == "%command%"

        # Test I: Default merge rules apply when older settings omit environmentVariableMerges
        print(f"\n{'='*60}")
        print("Test: Environment variable merge - defaults apply to older settings")
        print(f"{'='*60}")
        settings_i = make_settings([
            make_opt("hud-a", "DXVK_HUD=fps", priority=0),
            make_opt("hud-b", "DXVK_HUD=frametimes", priority=0),
        ])
        _, env_vars_i = get_final_args_details(settings_i, "123")
        expected_i = {"DXVK_HUD": "fps,frametimes"}
        match_i = env_vars_i == expected_i
        print(f"Result:   {env_vars_i}")
        print(f"Expected: {expected_i}")
        print(f"\n{'PASS' if match_i else 'FAIL'}")

    # Test J: ~ only expands at the start of a wrapper token
    with patch("run.shutil.which", return_value="/usr/bin/fake"):
        settings_j = make_settings([
            make_opt("tilde", "~/lsfg PROGRA~1 %command%"),
        ])
        final_args_j, _ = get_final_args_details(settings_j, "123")
        assert final_args_j == [
            os.path.expanduser("~/lsfg"), "PROGRA~1", "/path/to/game"
        ]

    # Test K: Missing wrappers are skipped but reported
    with patch(
        "run.shutil.which",
        side_effect=lambda cmd: None if cmd == "missing-wrapper" else "/usr/bin/fake",
    ):
        skipped_k = []
        settings_k = make_settings([
            make_opt("missing", "missing-wrapper --flag %command%", priority=10),
            make_opt("present", "mangohud %command%"),
        ])
        final_args_k, _ = get_final_args_details(settings_k, "123", skipped_k)
        assert final_args_k == ["mangohud", "/path/to/game"]
        assert skipped_k == [["missing-wrapper", "--flag"]]
        assert preview_command(settings_k, 123) == "missing-wrapper --flag mangohud %command%"

    # Old settings retain custom rules until saved with the canonical property.
    legacy_rule = {"id": "custom", "name": "CUSTOM_CONFIG", "delimiter": "::"}
    legacy_settings = make_settings([
        make_opt("custom-a", "CUSTOM_CONFIG=a"),
        make_opt("custom-b", "CUSTOM_CONFIG=b"),
    ])
    legacy_settings["envVariableMerges"] = [legacy_rule]
    assert get_environment_variable_merge_rules(legacy_settings) == {
        "CUSTOM_CONFIG": "::"
    }
    _, legacy_env = get_final_args_details(legacy_settings, "123")
    assert legacy_env == {"CUSTOM_CONFIG": "a::b"}

    # The canonical property wins, even when an older key is still present.
    for rules, expected in (
        ([], "b"),
        ([{**legacy_rule, "delimiter": ";"}], "a;b"),
        ([{**legacy_rule, "delimiter": ""}], "ab"),
    ):
        settings = {**legacy_settings, "environmentVariableMerges": rules}
        _, env = get_final_args_details(settings, "123")
        assert env == {"CUSTOM_CONFIG": expected}, (rules, env)
    assert get_environment_variable_merge_rules({"envVariableMerges": []}) == {}
    assert get_environment_variable_merge_rules({})["WINEDLLOVERRIDES"] == ";"
    print("Legacy and canonical environment variable merge settings: PASS")

    # An original that still holds DLO's own command (saved after another tool
    # wrapped %command% behind it) must not start DLO again from itself.
    from run import DLO_COMMAND_PATH
    for original in (
        "~/.dlo/run /usr/libexec/armada/armada-game-launch %command%",
        f"{DLO_COMMAND_PATH} /usr/libexec/armada/armada-game-launch %command%",
    ):
        settings = make_settings([], original_launch_options=original)
        with patch("run.shutil.which", return_value="/usr/bin/fake"):
            final_args, _ = get_final_args_details(settings, "123")
        assert final_args == ["/usr/libexec/armada/armada-game-launch", "/path/to/game"], final_args
    print("Original options without DLO's own command: PASS")

    # Restore sys.argv
    sys.argv = original_argv

    print("\n" + "="*60)
    print("All tests completed!")
    print("="*60)
