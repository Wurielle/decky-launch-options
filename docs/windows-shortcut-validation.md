# Windows launcher and live shortcut validation

See [Windows x64 behavior](decky-desktop-parity.md#windows-x64) for the
launcher command and [bundled Python](windows-python.md#build) for build prerequisites.
Use a disposable home and fixtures. Never enable client debugging, open a game,
point tests at a personal profile or write a running client's `shortcuts.vdf`.

## Repeat the isolated checks

From the repository root with desktop dependencies installed, run the focused
tests below. The native tests need Node on PATH and permission to bind a
temporary loopback socket. The Linux client fixture also needs a C compiler.

```sh
node --test apps/desktop/src-tauri/tests/shortcut-details.cjs
pnpm --filter desktop test --maxWorkers=1 tests/validation/windows-commands.test.ts src/app/desktop-core.test.ts src/app/options.test.ts src/app/runner.test.ts browser/overlay.test.mjs
pnpm --filter desktop test --maxWorkers=1 src/app/app.test.tsx -t "shortcut|copies the .* DLO command|opens developer logs|Inactive|automatic Apply|Windows launcher|Run "
cargo test --locked -j1 --manifest-path apps/desktop/src-tauri/Cargo.toml --lib -- shortcut malformed_binary authoritative_windows_ --test-threads=1
```

- The [Windows command tests](../apps/desktop/tests/validation/windows-commands.test.ts)
  exercise the desktop core with mocked native calls. Check quoting and
  Unicode, original arguments, account isolation, reopening, disabling an
  override and retry after an unconfirmed shutdown save. A direct command
  in the Windows browser preview only exercises the simulation.
- The [native tests](../apps/desktop/src-tauri/src/shortcuts/tests.rs) use a
  test-only loopback endpoint. The Rust client makes the discovery and WebSocket
  requests. The [fixture](../apps/desktop/src-tauri/tests/shortcut-client.cjs)
  runs the local production callback against a simulated shortcut. It reads,
  writes, rereads, rejects a stale change and clears the value. Only a temporary
  file holds the simulated client state. Endpoint ownership is tested separately
  with synthetic Linux process and socket records.
- The [library tests](../apps/desktop/src-tauri/src/steam_library/tests.rs)
  also exercise mock Linux account IPC, read-only fallback, conflicting
  notifications, identity checks and byte preservation. Never run the ignored
  signed-in client test as part of this procedure.

### Windows x64 launcher fixtures

On Windows x64, run the focused Rust tests from the root. The
[runtime tests](../apps/desktop/src-tauri/src/windows_runtime.rs) provision
temporary profiles and run the [game launcher](../tests/test_windows_runner.py)
and [recipe helper](../tests/test_windows_dlor.py) suites with the bundled
interpreter. The build needs the pinned archive. The launch tests use local
fixtures, simulated Steam data and mock downloads.

```sh
cargo test --locked -j1 --manifest-path apps/desktop/src-tauri/Cargo.toml --lib -- windows_runtime::tests windows_runner:: runner::storage::tests --test-threads=1
```

Check these outcomes separately from the installed window and tray tests.

1. Both `.cmd` entry points use the private interpreter with an empty
   `PATH`. Check paths with spaces, import isolation, missing file repair
   and preservation of custom files.
2. With automatic management on, test opening or reloading game details,
   choosing **Run** from the grid, list and details, and changing a launch
   option. Start with a verified empty field and no profile, then repeat
   with a previous direct command. Require the exact native launcher,
   preserved Original and required backups. Check silent success, failed
   saves blocking launch and **Inactive** with **Apply DLO command** after
   a verified failure. Check that opt-outs, managed wrappers and ambiguous
   fields prevent automatic replacement. Library refresh and preview alone
   must never change Steam. Verify one-time **Apply**, the copied command,
   composed preview, **Revert** and **Reset** separately.
3. Use distinct accounts with the same app ID. Check the [shared catalog
   and separate profiles and history](decky-desktop-parity.md#account-storage).
   Include conflicting legacy catalogs, interrupted saves, stale writes and
   pass-through when the launcher cannot identify the account or app.
   For shortcuts, verify a direct command and the same per-account backup
   handling. Use the [storage fixtures](../apps/desktop/src-tauri/src/runner/storage_tests.rs)
   to check migration independently of the earlier shortcut results below.
4. Inspect the temporary `.dlo/debug.log` and `.dlor/logs/run/` logs.
   Check helper failure, pinned cache reuse, fresh unpinned downloads,
   argument forwarding and the game's exit status. Use fixture executables
   and scripts throughout.

## Installed Windows shell checks

[Windows desktop validation](../.github/workflows/windows-validation.yml)
is manual-only. It builds the current-user NSIS release, runs focused frontend
and native tests, then stages the [installed app test](../apps/desktop/tests/validation/windows-shell.rs)
in the disposable checkout. No release or signing credentials are needed.

Run only on a fresh GitHub-hosted Windows x64 VM. The test refuses an existing
Steam registry key or default installation, app profile or startup entry. The
installation, HOME and WebView2 data use the runner temp directory. Windows
Known Folders and HKCU belong to the VM's disposable user. Changing HOME alone
does not isolate them. Never bypass these guards on a personal machine.

Check the job log for failures, warnings and which cases ran. A silent
installation followed by a separate launch checks the installed executable.
Record a launch by the installer itself separately if exercised.

1. Install into a path containing spaces. Verify the quoted Run entry with
   `--autostart` and the first-run marker. With a usable tray and the default
   **Start minimized** setting, a fresh manual, installer or login launch
   must leave the window hidden, without a taskbar button or foreground
   focus. Repeat with old preferences containing `"showTrayIcon": false`
   and no `startMinimized`. Expect the same behavior and a usable icon.
2. A repeated `--autostart` must leave the existing window alone. A normal
   relaunch, tray activation or **Open Launch Options** should reveal the
   same window and request focus. Check the native minimum against the
   display work area, resize, maximize and close to tray. Verify that
   reopening restores maximization and unmaximizing restores normal bounds.
3. With **Start minimized** off, check that a fresh launch opens the saved
   window and keeps the tray icon. Changing the switch must leave the
   running window, **Close to tray** and **Start at login** unchanged.
   Verify **Quit** from visible and hidden states, and exit on close with
   **Close to tray** off.
4. Without a usable tray, **Start minimized** stays editable. When on,
   require a minimized taskbar window without foreground focus and check
   taskbar restore. When off, expect a normal window. In either case,
   **Close to tray** is disabled, closing quits and the saved close choice
   survives. Remove only the test's own verified startup entry, check that
   the app respects the login opt-out and verify successful uninstall.

The test simulates notifications to the installed app's native tray window.
It cannot verify physical pointer targeting. If Explorer is missing, record
tray activation and hidden startup as unverified. An old `showTrayIcon`
value cannot simulate a missing tray.

## Evidence and limits

### Windows shortcut launches through Steam

On 2026-12-30, Steam launched the same disposable non-Steam shortcut twice
on Windows. It targeted an argument recorder. Only `LaunchOptions` changed
between runs, while Steam was fully closed. Both launches used
`steam://rungameid/` and exited successfully. Steam's process log matched
the recorded command lines. No game was launched.

The four test arguments were a unique flag, `"two words"`, `"資料 café"`
and `--end`. The two quoted values each remained a single argument.

| Launch options                                     | Raw Windows command line                                             | Arguments received by the recorder                                                  |
| -------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Four arguments only                                | Quoted recorder path followed by the four arguments                  | Exactly the four arguments, in order                                                |
| Leading `%command%` followed by the same arguments | One leading space, the four arguments, then the quoted recorder path | The same four arguments plus the recorder's own executable path as a fifth argument |

Steam consumed the leading marker without substituting the executable
path in place. **Use direct arguments without a leading `%command%` for
Windows shortcuts.** Only this position, target and client version were
tested. The earlier staged Blender test did not establish launch behavior.

The [desktop composer](../apps/desktop/src/app/options.ts) now removes every
standalone `%command%` and `"%command%"` from Windows shortcut commands,
including repeated markers anywhere in the result. For example, `-log`,
`%command% -log` and `"%command%" -log` all yield `-log` with an empty
Original. Embedded text such as `--label=%command%` stays intact. Keep
`%command%` intact in the managed Steam game launcher.

The [preview, Apply and automatic edits](../apps/desktop/src/app/desktop-core.ts)
use the same composition. When it is blank, **Pretty** shows only **Default**,
**Inline** is empty and **Copy to clipboard** is disabled. Opening Windows
shortcut details or choosing **Run** does not install a launcher. Backups
and **Revert** retain the exact Original, including any placeholders.

After each exit, the saved shortcut showed the expected launch options
and a recorded play time. Cleanup restored the original absence of
`shortcuts.vdf`. No verified live editor listener was available and debugging
stayed off. These launches did not exercise live editing.

### Isolated shortcut checks

**Windows x64 shortcuts, 2026-12-30.** The initial 81 isolated checks passed.
After the composition change, all 200 desktop tests, 5 callback tests and
9 focused native tests passed on Windows x64 (MSVC). No Steam client or
game participated in these isolated checks.

- With automatic shortcut management off, opening and editing left the
  field unchanged until **Apply**. The mocked native boundary received
  the composed command directly. Reopening, **Revert**, **Reset** with empty
  Original and retry after a failed write passed.
- [Composition tests](../apps/desktop/src/app/options.test.ts) cover quoted
  and repeated markers, Unicode, embedded text, wrappers, overrides and
  unchanged Windows game and Linux behavior. The updated Windows command
  tests check automatic edits, migration from earlier direct writes,
  unchanged fields, exact **Revert** and reapplying after a restore.
  The [app test](../apps/desktop/src/app/app.test.tsx) checks the blank
  preview and empty write with mocked native calls.
- The simulated client confirmed both the placeholder and override forms
  passed directly to the transport fixture, bypassing composition. It
  rejected a stale edit and confirmed a clear. The loopback fixture bypasses
  Windows Steam IPC and process ownership checks.
- [Windows file tests](../apps/desktop/src-tauri/src/steam_library/windows_runner.rs)
  verified account-local settings and history, read-only recovery, a fresh
  library read, byte-preserving restoration and the previous file in
  `shortcuts.vdf.bak`. A pending live edit failed after simulated client exit.
  Passing the reopened field directly to Node without a shell gave it the
  literal argument `%command%`, followed by `C:\Game Data\資料`, `-profile`,
  `A B` and `-log`. This measures how Node parses a Windows command line.

### Managed Windows games

**Live Steam on Windows.** Steam passed an expanded executable path to a
temporary probe invoked with an explicit `.cmd` extension. The probe
recorded the path without starting the app. The final generated command
and bundled runtime remain unverified through Steam, including argument
expansion and the account and app context received at launch.

**Isolated checks.** The [native launcher fixture](../apps/desktop/src-tauri/src/steam_library/windows_runner.rs)
replaces `%command%` itself with a test child and removes `SteamAppId`.
It checks the generated field and pass-through path. The Python suite
simulates the Steam account and app context separately. The installed shell
workflow exercises packaging and desktop behavior without Steam.

### Earlier shortcut validation

The Linux x64 validation passed 5 callback
tests, 9 native shortcut tests, 6 additional offline file tests and 20
selected desktop tests. The native
checks used an isolated build of the relevant modules. Two fixture failures
led to fixes. An incomplete cached notification now waits for the shortcut
field within the existing deadline, rechecking identity before any write.
Out-of-range IDs can no longer wrap into a matching 32-bit ID.

The native shortcut, library and Windows IPC modules and the Windows shell
test passed x64 MSVC target type checks in that validation. That run did
not dispatch the installed shell workflow or verify the new Windows launcher.

A passive Linux check found no matching local listener. That check queried
no real Steam session.

### Remaining live Windows shortcut checks

For either check, use an authorized disposable Windows x64 environment
with its own Windows user, signed-in test Steam account and dedicated
non-Steam shortcut targeting a harmless argument recorder. Keep personal
profiles and libraries out of the test. Never enable debugging or launch a game.

1. **Live editing.** Require verified Steam IPC for the active account and
   process, an existing listener at `127.0.0.1:8080` and a single eligible
   `SharedJSContext` on `https://steamloopback.host/`. The listener and
   accepted connections must belong to `steamwebhelper.exe` under that
   Steam installation and process tree. Match the account, shortcut ID,
   name, executable, start directory and previous field. Confirm a direct
   edit and clear through `strShortcutLaunchOptions` notifications and fresh
   reads. Check each value after a clean client restart. Restore the original
   test value through the client. If verification fails, keep live
   editing read-only. Fully exit Steam and choose
   **Refresh library** before any separate offline edit.
2. **Other placeholder positions.** A leading marker was tested. To check a
   marker after a prefix or between arguments, configure the shortcut while
   Steam is fully closed. Compare the raw command line and recorded arguments
   with a control launch through Steam. This requires no live editing endpoint.
