"""Run with python.exe -IB tests/test_windows_runner.py on Windows."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import run


@unittest.skipUnless(sys.platform == 'win32', 'requires Windows')
class WindowsRunner(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name) / "User's profile & 雪"
        self.dlo = self.home / '.dlo'
        self.dlo.mkdir(parents=True)
        self.log = self.dlo / 'debug.log'
        self.trace = self.home / 'launches'
        self.game = self.home / 'my game.py'
        self.game.write_text(
            'import json, os, sys\n'
            'with open(os.environ["DLO_TRACE"], "a") as out:\n'
            '    print(json.dumps([sys.argv[1:], os.getenv("DLO_TEST")]), file=out)\n'
            'sys.exit(int(os.environ.get("DLO_TEST_EXIT", "37")))\n'
        )
        self.flags = ['--AppId=999', 'two words', '雪', 'C:\\Game Files\\', '', r'a\b\c']
        self.args = [sys.executable, '-IB', str(self.game), *self.flags]
        self.profile = {'state': {}}
        self.settings = {'profiles': {'42': self.profile}, 'launchOptions': []}
        self.account = self.dlo / 'accounts' / '4294967295' / 'settings.json'
        self.account.parent.mkdir(parents=True)
        self.enterContext(patch.dict(os.environ, USERPROFILE=str(self.home), HOME=str(self.home),
                                     SteamAppId='42', STEAM_COMPAT_APP_ID='999', DLO_TRACE=str(self.trace)))
        os.environ.pop('DLO_TEST', None)
        os.environ.pop('DLO_TEST_EXIT', None)
        self.enterContext(patch.multiple(run, SETTINGS_FOLDER_PATH=str(self.dlo),
                                         SETTINGS_PATH=str(self.dlo / 'settings.json'),
                                         DLO_COMMAND_PATH=str(self.dlo / 'run'), LOG_FILE=str(self.log)))
        self.enterContext(patch.object(sys, 'argv', ['run.py', *self.args]))
        self.open_key = self.enterContext(patch('winreg.OpenKey'))
        self.query = self.enterContext(patch('winreg.QueryValueEx', return_value=(4294967295, 4)))

    def launch(self, flags=None, env=None):
        self.account.write_text(json.dumps(self.settings), encoding='utf-8')
        self.trace.unlink(missing_ok=True)
        original = os.getenv('DLO_TEST')
        self.assertEqual(run.main(), 37)
        self.assertEqual(json.loads(self.trace.read_text()), [self.flags if flags is None else flags, env])
        self.assertEqual(os.getenv('DLO_TEST'), original)

    def test_hidden_controls_never_reach_the_preview_or_process(self):
        self.profile.update(state={'old': True, 'off': False, 'selected': True})
        self.settings['hiddenLaunchOptions'] = [
            'option:old', 'option:off', 'option:global', 'value:mode', 'value:quality',
        ]
        self.settings['launchOptions'] = [
            {'id': 'old', 'on': 'DLO_TEST=on %command% -old'},
            {'id': 'off', 'off': 'DLO_TEST=off %command% -off'},
            {'id': 'global', 'on': '-global', 'enableGlobally': True},
            {'id': 'selected', 'valueId': 'mode', 'on': '-selected'},
            {'id': 'new', 'valueId': 'mode', 'on': '-new', 'enableGlobally': True},
            {'id': 'fallback', 'valueId': 'quality', 'on': '-fallback', 'fallbackValue': True},
            {'id': 'mode', 'off': '-kept'},
        ]
        self.assertEqual(run.preview_command(self.settings, 42), '%command% -kept')
        self.launch([*self.flags, '-kept'])

    def test_account_options_and_log(self):
        import winreg
        self.profile.update(state={'mine': True}, originalLaunchOptions='DLO_TEST=base %command% -old')
        self.settings['environmentVariableMerges'] = [{'name': 'DLO_TEST', 'delimiter': ';'}]
        self.settings['launchOptions'] = [
            {'id': 'low', 'on': 'DLO_TEST=low %command% -low', 'enableGlobally': True},
            {'id': 'mine', 'on': 'DLO_TEST="high value" %command% -high', 'valueId': 'group', 'priority': 10},
            {'id': 'other', 'on': '-wrong', 'valueId': 'group', 'enableGlobally': True},
            {'id': 'restricted', 'requireExplicitSelection': True, 'off': '-wrong'},
        ]
        self.assertEqual(run.preview_command(self.settings, 42),
                         'DLO_TEST="base;low;high value" %command% -old -high -low')
        self.launch([*self.flags, '-old', '-high', '-low'], 'base;low;high value')
        self.open_key.assert_called_once_with(winreg.HKEY_CURRENT_USER, r'Software\Valve\Steam\ActiveProcess')
        self.query.assert_called_once_with(self.open_key.return_value.__enter__.return_value, 'ActiveUser')
        log = self.log.read_text(encoding='utf-8')
        self.assertIn('AppID: 42', log)
        self.assertIn('DLO_TEST=base;low;high value', log)
        self.assertIn('雪', log)

    def test_preview_uses_only_the_draft_and_known_launcher_paths(self):
        self.profile['originalLaunchOptions'] = (
            r'"%USERPROFILE%\.DLO\RUN.CMD" ~\missing %command% -original'
        )
        self.settings['launchOptions'] = [
            {'id': 'setup', 'enableGlobally': True,
             'on': r'echo "a && b" && set "X=1" && Mixed.Case=One ~/.DLOR/run.CMD first install -- %command%'},
            {'id': 'second', 'off': r'mixed.case=Two ~/.dlor/run mod install -- %command%'},
        ]
        self.settings['environmentVariableMerges'] = [{'name': ' Mixed.case ', 'delimiter': ','}]
        before = json.dumps(self.settings)
        helper = f'"{self.dlo}\\python\\python.exe" -IB "{self.home}\\.dlor\\run.py"'
        expected = (r'echo "a && b" && set "X=1" && MIXED.CASE=One,Two ~\missing '
                    f'{helper} first install -- {helper} mod install -- %command% -original')
        for target in ('builtins.open', 'pathlib.Path.open', 'os.stat', 'os.path.expandvars',
                       'os.path.expanduser', 'os.path.realpath', 'shutil.which', 'run.get_settings',
                       'run.get_steam_appid', 'run.write_logs', 'run.windows_shell',
                       'run.windows_spawn', 'subprocess.Popen'):
            self.enterContext(patch(target, side_effect=AssertionError(target)))
        with patch.object(sys, 'argv', None), patch.object(os, 'environ', None):
            self.assertEqual(run.preview_command(self.settings, 42), expected)
        self.assertEqual(json.dumps(self.settings), before)
        self.open_key.assert_not_called()
        self.query.assert_not_called()

    def test_preview_override_round_trips_native_arguments(self):
        executable = str(self.home / 'my override.exe')
        args = [executable, r'a\b\c', 'a"b', '', 'C:\\Game Files\\', 'C:\\', 'x&&y\\', '%PATH%', '--preview']
        self.profile.update(originalLaunchOptions='  ', overrideCommandEnabled=False,
                            overrideCommand=subprocess.list2cmdline(args))
        self.assertEqual(run.preview_command(self.settings, 42), '%command%')
        self.profile.update(overrideCommandEnabled=True, originalLaunchOptions='%command% -old -- -tail')
        self.settings['launchOptions'] = [
            {'id': 'option', 'enableGlobally': True,
             'on': r'OptiScaler_V-Sync_X="two words" %command% -new -- -extra -- -last'}
        ]
        preview = run.preview_command(self.settings, 42)
        self.assertIn(r'"x&&y\\"', preview)
        self.assertNotIn('%command%', preview)
        argv, env = run.get_final_args_details(self.settings, 42)
        self.assertEqual(env, {'OPTISCALER_V-SYNC_X': 'two words'})
        self.assertEqual(argv, [*args, '-old', '-new', '--', '-tail', '-extra', '--', '-last'])
        self.assertEqual(run.split_command_args(preview), ['OPTISCALER_V-SYNC_X=two words', *argv])
        self.profile['overrideCommand'] = 'tool.exe "%command%"'
        self.assertIn('tool.exe "%command%" -old', run.preview_command(self.settings, 42))

    def test_invalid_context_never_guesses_an_account_or_app(self):
        self.settings['launchOptions'] = [{'id': 'global', 'on': '-wrong', 'enableGlobally': True}]
        (self.dlo / 'settings.json').write_text(json.dumps(self.settings))
        for value in ('', '0', '-1', '+42', '٤٢', '4294967296', '42 '):
            with patch.dict(os.environ, SteamAppId=value):
                self.launch()
        self.open_key.assert_not_called()
        for user in [(0, 4), (-1, 4), (4294967296, 4), ('4294967295', 1), (4294967295, 11), (7, 4)]:
            self.query.return_value = user
            self.launch()
        self.open_key.side_effect = PermissionError()
        self.launch()

    def test_scoped_profile_and_pending_commit_precede_legacy(self):
        catalog = {'_dloVersion': 2, 'launchOptions': [
            {'id': 'mine', 'on': '-scoped', 'off': ''},
            {'id': 'shared', 'on': '-global', 'enableGlobally': True},
        ]}
        profile = {'profiles': {'42': {'state': {'mine': True}}}}
        root = self.dlo / 'settings.json'
        root.write_text(json.dumps(catalog))
        account = self.dlo / 'stores/steam/4294967295/settings.json'
        account.parent.mkdir(parents=True)
        account.write_text(json.dumps(profile))
        self.settings['launchOptions'] = [{'id': 'old', 'on': '-legacy', 'enableGlobally': True}]
        self.launch([*self.flags, '-scoped', '-global'])
        journal = self.dlo / '.settings-pending.json'
        catalog['launchOptions'][1]['on'] = '-pending'
        pending = {'store': 'steam', 'accountId': 7, 'global': catalog, 'account': {'profiles': {}}}
        journal.write_text(json.dumps(pending))
        self.launch([*self.flags, '-scoped', '-pending'])
        pending['accountId'] = 4294967295
        journal.write_text(json.dumps(pending))
        self.launch([*self.flags, '-pending'])
        self.assertEqual(json.loads(journal.read_text()), pending)
        self.assertEqual(json.loads(account.read_text()), profile)
        self.assertNotEqual(json.loads(root.read_text()), catalog)
        self.query.return_value = (7, 4)
        self.launch([*self.flags, '-pending'])

    def test_unmigrated_account_uses_its_own_catalog_and_invalid_files_fail_closed(self):
        root = self.dlo / 'settings.json'
        catalog = {'_dloVersion': 2, 'launchOptions': [
            {'id': 'shared', 'on': '-wrong', 'enableGlobally': True},
        ]}
        root.write_text(json.dumps(catalog))
        self.settings['launchOptions'] = [{'id': 'old', 'on': '-legacy', 'enableGlobally': True}]
        self.launch([*self.flags, '-legacy'])
        self.assertFalse((self.dlo / 'stores').exists())
        account = self.dlo / 'stores/steam/4294967295/settings.json'
        account.parent.mkdir(parents=True)
        for bad in (None, [], {'profiles': []}, {'profiles': {}, 'launchOptions': []}):
            account.write_text(json.dumps(bad))
            self.launch()
        account.write_text('{"profiles": {}}')
        journal = self.dlo / '.settings-pending.json'
        for bad in (True, 0, '4294967295', 4294967296):
            journal.write_text(json.dumps({'store': 'steam', 'accountId': bad,
                                           'global': catalog, 'account': {'profiles': {}}}))
            self.launch()
        journal.unlink()
        for version in (None, True, 2.0, 3):
            root.write_text(json.dumps({**catalog, '_dloVersion': version}))
            self.launch()
        root.write_text(json.dumps(catalog))
        os.link(account, self.dlo / 'linked')
        self.launch()

    def test_shortcut_and_windows_arguments(self):
        os.environ['SteamAppId'] = '3000000000'
        self.settings['profiles'] = {'3000000000': self.profile}
        extra = [r'C:\path=1\game', '--', 'space & 雪', 'C:\\Folder Name\\', 'a"b', '%PATH%', '']
        self.profile['originalLaunchOptions'] = subprocess.list2cmdline(extra)
        self.launch([*self.flags, *extra])

    def test_override_and_failed_start_restore_the_original(self):
        self.profile.update(overrideCommandEnabled=True,
                            overrideCommand=subprocess.list2cmdline([*self.args[:3], 'replacement']))
        self.settings['launchOptions'] = [{'id': 'global', 'on': 'DLO_TEST=yes %command% -new', 'enableGlobally': True}]
        self.launch(['replacement', '-new'], 'yes')
        self.profile['overrideCommand'] = f'"{self.home}\\missing game.exe"'
        self.launch()
        self.profile['overrideCommand'] = f'"{self.home}\\missing wrapper.cmd"'
        self.launch()

    def test_failed_override_after_setup_restores_original_environment(self):
        self.profile.update(
            originalLaunchOptions='set "DLO_TEST=%DLO_TEST%-setup" && DLO_TEST=composed %command% -new',
            overrideCommandEnabled=True,
            overrideCommand=subprocess.list2cmdline([*self.args[:3], 'replacement']),
        )
        self.launch(['replacement', '-new'], 'composed-setup')
        self.profile['overrideCommand'] = f'"{self.home}\\missing game.exe"'
        self.launch()
        os.environ['DLO_TEST'] = 'original'
        self.launch(env='original')

    def test_setup_with_many_short_environment_variables(self):
        from multiprocessing.shared_memory import SharedMemory

        os.environ.update({f'DLO_SHORT_{n}': 'x' * 30 for n in range(300)})
        os.environ['DLO_TEST'] = 'original-only'
        self.profile['originalLaunchOptions'] = (
            'set "DLO_TEST=%DLO_TEST%-%DLO_SHORT_299%" && DLO_TEST=composed %command% -new'
        )
        shell = run.windows_shell

        def bounded_shell(command, env):
            # Some cmd versions forward oversized values. Exercise the limit
            # consistently, then run the actual setup and resumed interpreter.
            return shell(command, {k: v for k, v in env.items() if len(v) <= 8191})

        with patch.object(run, 'windows_shell', side_effect=bounded_shell) as setup:
            self.launch([*self.flags, '-new'], 'composed-' + 'x' * 30)
            self.profile.update(overrideCommandEnabled=True, overrideCommand=f'"{self.home}\\missing.exe"')
            self.launch(env='original-only')
        self.assertEqual(setup.call_count, 2)
        self.assertNotIn('original-only', self.log.read_text(encoding='utf-8'))
        for call in setup.call_args_list:
            command, env = call.args
            self.assertNotIn('original-only', command)
            self.assertFalse(any('original-only' in value for value in env.values()))
            name = env['_DLO_NEXT']
            self.assertLess(len(name), 128)
            with self.assertRaises(FileNotFoundError):
                SharedMemory(name)

    def test_bad_settings_or_unwritable_log_still_launch(self):
        self.settings['profiles'] = []
        self.launch()
        self.log.unlink()
        self.log.mkdir()
        self.settings['profiles'] = {'42': {'originalLaunchOptions': '%command% --ok'}}
        self.launch([*self.flags, '--ok'])

    def test_no_retry_after_spawn(self):
        for setup in ([], ['set "DLO_TEST=setup"']):
            with self.subTest(setup=setup), patch.object(subprocess, 'Popen') as spawn:
                spawn.return_value.wait.side_effect = OSError()
                with self.assertRaises(OSError):
                    run.launch_windows(self.args, ['override.exe'], {}, setup)
                spawn.assert_called_once()

    def test_batch_wrapper_forwards_remaining_arguments(self):
        wrapper = self.home / 'my wrapper.cmd'
        wrapper.write_bytes(b'@echo off\r\n%*\r\nexit /b %errorlevel%\r\n')
        self.profile['originalLaunchOptions'] = f'"{wrapper}" %command% "a&b" "%PATH%"'
        self.launch([*self.flags, 'a&b', '%PATH%'])

    def test_pre_commands_and_failed_chain(self):
        from multiprocessing.shared_memory import SharedMemory

        self.profile['originalLaunchOptions'] = (
            'cd /d "%USERPROFILE%" && echo "a && b" > launches.pre && '
            'set "DLO_TEST=setup" && %command% "a&b" "%PATH%"'
        )
        self.launch([*self.flags, 'a&b', '%PATH%'], 'setup')
        self.assertEqual(Path(str(self.trace) + '.pre').read_text().strip(), '"a && b"')
        self.assertIn('[Pre-launch Shell Commands]', self.log.read_text(encoding='utf-8'))
        self.trace.unlink()
        self.profile['originalLaunchOptions'] = 'exit /b 19 && %command%'
        self.account.write_text(json.dumps(self.settings))
        with patch.object(run, 'windows_shell', wraps=run.windows_shell) as setup:
            self.assertEqual(run.main(), 19)
        self.assertFalse(self.trace.exists())
        with self.assertRaises(FileNotFoundError):
            SharedMemory(setup.call_args.args[1]['_DLO_NEXT'])

    def test_recursion_guards_and_missing_recipe(self):
        self.settings['launchOptions'] = [{'id': 'recipe', 'on': '~/.dlor/run mod install -- %command% -new',
                                           'enableGlobally': True}]
        expected = (f'"{self.dlo}\\python\\python.exe" -IB "{self.home}\\.dlor\\run.py" '
                    'mod install -- %command% -new')
        for command in ('~/.dlo/run %command%', r'"%USERPROFILE%\.DLO\RUN.CMD" %command%',
                        f'cmd.exe /d /s /c ""{self.dlo}\\run.cmd" %command%"'):
            self.profile.update(originalLaunchOptions=command, overrideCommandEnabled=True, overrideCommand=command)
            self.assertEqual(run.preview_command(self.settings, 42), expected)
            self.launch([*self.flags, '-new'])
            self.assertIn('[Skipped Wrappers', self.log.read_text(encoding='utf-8'))
        self.profile['originalLaunchOptions'] = f'"{self.dlo}\\run.cmd" %command% -old'
        self.launch([*self.flags, '-old', '-new'])

    def offline_recipes(self, body):
        dlor = self.home / '.dlor'
        dlor.mkdir()
        (dlor / 'response').write_bytes(body)
        # Replace only the HTTPS transport inside the child launcher.
        offline = b"""import http.client, sys
from pathlib import Path
from unittest.mock import MagicMock
assert sys.flags.isolated and sys.flags.dont_write_bytecode
http.client.HTTPSConnection = MagicMock()
response = http.client.HTTPSConnection.return_value.getresponse.return_value.__enter__.return_value
body = Path(__file__).with_name('response').read_bytes()
response.status, response.length = 200, len(body)
response.read1.side_effect = [body, b""]
"""
        (dlor / 'run.py').write_bytes(offline + (ROOT / 'defaults/dlor-run.py').read_bytes())
        return dlor

    def test_recipe_uses_same_interpreter_without_a_shell(self):
        dlor = self.offline_recipes(
            b"import sys; print('install=' + sys.argv[1]); assert len(sys.argv) == 2; sys.exit(19)"
        )
        self.profile['originalLaunchOptions'] = (
            'DLOR_REPOSITORY="Example/Fork" ~/.dlor/run mod install ' + 'a' * 40 + ' -- %command% -new'
        )
        self.settings['launchOptions'] = [
            {'id': 'dev', 'on': '~/.dlor/run.cmd mod next -- %command%', 'enableGlobally': True},
        ]
        os.environ.pop('STEAM_COMPAT_INSTALL_PATH', None)
        with (patch.object(run, 'windows_shell', side_effect=AssertionError),
              patch.object(run, 'windows_spawn', wraps=run.windows_spawn) as spawn):
            self.launch([*self.flags, '-new'])
        prefix = [sys.executable, '-IB', str(dlor / 'run.py')]
        self.assertEqual(spawn.call_args.args[0], [
            *prefix, 'mod', 'install', 'a' * 40, '--', *prefix, 'mod', 'next', '--', *self.args, '-new',
        ])
        logs = [file.read_text(encoding='utf-8') for file in sorted((dlor / 'logs/run').glob('*.log'))]
        self.assertEqual(len(logs), 2)
        self.assertIn('/Example/Fork/' + 'a' * 40 + '/recipes/mod/scripts/install.py', logs[0])
        self.assertIn('/Example/Fork/refs/heads/dev/recipes/mod/scripts/next.py', logs[1])
        for log in logs:
            self.assertIn('install=' + str(Path(sys.executable).parent), log)
            self.assertIn('exit status 19', log)

    def test_optiscaler_wine_setup_in_original_and_imported_recipe(self):
        wine = 'export WINEDLLOVERRIDES="${WINEDLLOVERRIDES:+$WINEDLLOVERRIDES;}${DLOR_OPTISCALER_PROXY:-dxgi}=n,b"'
        pin = '4140422d027c98711faff5ebb82868ca72dcb149'
        launch = f'SteamDeck=0 ~/.dlor/run dlor-optiscaler install {pin} -- %command%'
        command = f'{wine} && {launch}'
        dlor = self.offline_recipes(b"""import json, os, sys
from pathlib import Path
Path.home().joinpath('helper.json').write_text(json.dumps([
    sys.argv[1:], os.environ['SteamDeck'], os.getenv('DLOR_OPTISCALER_PROXY'), os.getenv('WINEDLLOVERRIDES')
]))
""")
        install = self.home / 'Empty Game & 雪'
        install.mkdir()
        os.environ.update(STEAM_COMPAT_INSTALL_PATH=str(install), WINEDLLOVERRIDES='existing', PATH='')
        os.environ.pop('DLOR_OPTISCALER_PROXY', None)
        result = self.home / 'helper.json'
        self.profile['originalLaunchOptions'] = command
        preview = (f'"{self.dlo}\\python\\python.exe" -IB "{dlor}\\run.py" '
                   f'dlor-optiscaler install {pin} -- %command%')
        self.assertEqual(run.preview_command(self.settings, 42), f'STEAMDECK=0 {preview}')
        self.launch()
        self.assertEqual(json.loads(result.read_text()), [[str(install)], '0', None, 'existing'])
        result.unlink()

        self.profile.pop('originalLaunchOptions')
        self.profile['state'] = {'dlor-optiscaler-install': True, 'dlor-optiscaler-proxy-winmm': True}
        self.settings['launchOptions'] = [
            {'id': 'dlor-optiscaler', 'valueId': 'dlor-optiscaler', 'on': '', 'fallbackValue': True},
            {'id': 'dlor-optiscaler-install', 'valueId': 'dlor-optiscaler', 'on': command},
            {'id': 'dlor-optiscaler-proxy-winmm', 'valueId': 'dlor-optiscaler-proxy',
             'on': 'DLOR_OPTISCALER_PROXY="winmm"'},
        ]
        expected = f'STEAMDECK=0 DLOR_OPTISCALER_PROXY=winmm {preview}'
        self.assertEqual(run.preview_command(self.settings, 42), expected)
        self.launch()
        self.assertEqual(json.loads(result.read_text()), [[str(install)], '0', 'winmm', 'existing'])
        self.assertEqual(len(list((dlor / 'logs/run').glob('*.log'))), 2)
        self.assertEqual(list(install.iterdir()), [])

        setup = 'set "DLO_TEST=setup"'
        self.settings['launchOptions'][1]['on'] = f'{setup} && {command}'
        self.assertEqual(run.preview_command(self.settings, 42), f'{setup} && {expected}')
        self.launch(env='setup')
        self.settings['launchOptions'][1]['on'] = f'{wine} && exit /b 19 && {launch}'
        self.account.write_text(json.dumps(self.settings))
        self.trace.unlink()
        result.unlink()
        self.assertEqual(run.main(), 19)
        self.assertFalse(self.trace.exists())
        self.assertFalse(result.exists())

        with patch.object(run, 'WINDOWS', False):
            self.assertEqual(run.parse_launch_option(command)['pre_commands'], [wine])
        for other in (launch.replace('install', 'uninstall'), launch.replace('dlor-optiscaler', 'other'),
                      '%command%'):
            self.assertEqual(run.parse_launch_option(f'{wine} && {other}')['pre_commands'], [wine])
        custom = 'export WINEDLLOVERRIDES="custom"'
        self.assertEqual(run.parse_launch_option(f'{custom} && {launch}')['pre_commands'], [custom])

    def test_shim_offline_without_path_or_registry(self):
        python = Path(sys.executable).parent
        if not list(python.glob('python*._pth')):
            self.skipTest('requires embedded CPython')
        (self.dlo / 'python').mkdir()
        for pattern in ('python.exe', '*.dll', 'python*.zip', 'python*._pth', '*.pyd'):
            for path in python.glob(pattern):
                shutil.copyfile(path, self.dlo / 'python' / path.name)
        for name in ('run.py', 'shared.py'):
            shutil.copyfile(ROOT / name, self.dlo / name)
        shim = self.dlo / 'run.cmd'
        shutil.copyfile(ROOT / 'defaults' / 'dlo-run.cmd', shim)
        env = os.environ.copy()
        env.pop('STEAMAPPID')
        env['PATH'] = ''
        env['DLO_TEST_EXIT'] = '-1'
        cmd = Path(env['SYSTEMROOT']) / 'System32' / 'cmd.exe'
        for missing in (None, 'shared.py', 'run.py', 'python/python.exe'):
            if missing:
                (self.dlo / missing).unlink()
            self.trace.unlink(missing_ok=True)
            self.log.unlink(missing_ok=True)
            result = subprocess.run(f'"{cmd}" /d /s /c ""{shim}" {subprocess.list2cmdline(self.args)}"',
                                    executable=cmd, cwd=self.home, env=env, timeout=15)
            self.assertEqual(result.returncode, 0xFFFFFFFF)
            self.assertEqual(json.loads(self.trace.read_text()), [self.flags, None])
            if not missing:
                self.assertIn('AppID: None', self.log.read_text(encoding='utf-8'))
            else:
                self.assertFalse(self.log.exists())
                shutil.copyfile(python / 'python.exe' if missing.startswith('python/') else ROOT / missing,
                                self.dlo / missing)


if __name__ == '__main__':
    unittest.main()
