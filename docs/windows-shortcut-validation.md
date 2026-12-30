# Windows and live shortcut validation

See [Decky and desktop parity](decky-desktop-parity.md) for the behavior to preserve.
Use a disposable home and fixtures. Never enable client debugging, open a game,
point tests at a personal profile or write a running client's `shortcuts.vdf`.

## Repeat the isolated checks

From the repository root with desktop dependencies installed, run the focused
tests below. The native tests need Node on PATH. The Linux client fixture also
needs a C compiler and permission to bind a temporary loopback socket.

```sh
node apps/desktop/src-tauri/tests/shortcut-details.cjs
pnpm --filter desktop test --maxWorkers=1 tests/validation/windows-commands.test.ts
cargo test --locked -j1 --manifest-path apps/desktop/src-tauri/Cargo.toml --lib -- shortcut --test-threads=1
```

- The [direct command tests](../apps/desktop/tests/validation/windows-commands.test.ts)
  exercise the desktop core without a Linux runner. Only the native save is
  mocked. Check quoting and Unicode, original arguments, account isolation,
  reopening, disabling an override and retry after an unconfirmed shutdown save.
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

## Native Windows run

[Windows desktop validation](../.github/workflows/windows-validation.yml)
is manual-only. It builds the current-user NSIS release, runs focused frontend
and native tests, then stages the [installed app test](../apps/desktop/tests/validation/windows-shell.rs)
in the disposable checkout. No release or signing credentials are needed.

Run only on a fresh GitHub-hosted Windows x64 VM. The test refuses an existing
Steam registry key or default installation, app profile or startup entry. The
installation, HOME and WebView2 data use the runner temp directory. Windows
Known Folders and HKCU belong to the VM's disposable user. Changing HOME alone
does not isolate them. Never bypass these guards on a personal machine.

Check the job log for each failure or warning.

1. Install silently into a path containing spaces and open the installed app.
   Require a minimized taskbar window without foreground focus. Check that
   a login launch leaves it minimized and a normal relaunch restores it.
   Verify the quoted Run entry with `--autostart` and first-run marker.
2. Check the native minimum against the display work area, resize, maximize,
   close and verify saved state. Check that the next normal window restores
   its previous client size.
3. With Explorer, check close to tray, second-launch restore, quiet startup,
   tray activation, both menu labels and Quit from visible and hidden states.
   This sends simulated notifications to the installed app's own native tray
   window. It does not test physical pointer targeting. A missing shell emits
   a warning and leaves the tray and quiet startup checks unverified.
4. Remove only the test's own verified startup entry. Disable the tray and
   relaunch with `--autostart`. Require a minimized taskbar window, restoration
   to the saved maximized state and then the original normal bounds, preserved
   startup opt-out, clean shutdown on close and successful uninstall.

## Evidence and limits

The Linux x64 validation passed 5 callback tests, 9 native shortcut tests,
6 additional offline file tests and 20 selected desktop tests. The native
checks used an isolated build of the relevant modules. Two fixture failures
led to fixes. An incomplete cached notification now waits for the shortcut
field within the existing deadline, rechecking identity before any write.
Out-of-range IDs can no longer wrap into a matching 32-bit ID.

The native shortcut, library and Windows IPC modules and the Windows shell
test passed x64 MSVC target type checks. A full Windows package, installation
and runtime still need a native run. The workflow was not dispatched.

A passive Linux check found no matching local listener. No real Steam session
was queried. Real-client compatibility still needs an authorized disposable
client with verified IPC, matching account and shortcut identity and an
already available local `SharedJSContext`. Without those prerequisites keep
live shortcuts read-only. Fully exit the client and refresh the library for
offline editing.
