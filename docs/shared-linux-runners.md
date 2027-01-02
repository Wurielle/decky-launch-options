# Shared Linux launchers

A Linux desktop installation can manage games without Decky. Both apps use
the same files for the same OS user. The Steam launch field remains exactly
`~/.dlo/run %command%`. The composed command is a preview. For Windows x64,
see the [Windows launcher and shortcut exception](decky-desktop-parity.md#windows-x64).

## Files and provenance

| Installed file | Canonical source | Role |
| --- | --- | --- |
| `~/.dlo/run` | [defaults/dlo-run.sh](../defaults/dlo-run.sh) | Bash entry point, forwards the original argument vector and handles the Steam app ID fallback |
| `~/.dlo/run.py` | [run.py](../run.py) | Reads the active profile, applies selections, environment merges, wrappers and overrides, logs and executes the command |
| `~/.dlo/shared.py` | [shared.py](../shared.py) | Locates the shared settings |
| `~/.dlor/run` | [defaults/dlor-run.sh](../defaults/dlor-run.sh) | Fetches or reuses the requested recipe helper and launches the game |

The DLOR script is the project's MIT-licensed `defaults/dlor-run.sh` from
`origin/with-store` at `d7a7e5f1b61db00a689de1d40abb6f6914c0c1e3`. Its
SHA-256 is `4f97e9bab59092dbb096ae7a454e3322fb52deb6b30989f5bb866aaff9e8618b`.
The shared [run.py](../run.py) now also handles Windows launches.
See [LICENSE](../LICENSE).
The Bash entry point replaces the old plugin-directory and desktop-only
delegates. It invokes `/usr/bin/python3 -EsSB` on the shared script, using
only the standard library and the adjacent helper.

Both clients use the [version 2 catalog and account files](decky-desktop-parity.md#account-storage).
The shared catalog is `~/.dlo/settings.json`. Each Steam account has its
own `settings.json` and `backups/<app-id>/*.txt` under
`~/.dlo/stores/steam/<account-id>/`. The current launch log is
`~/.dlo/debug.log`. DLOR writes timestamped logs in `~/.dlor/logs/run/`
and caches pinned recipe helpers under
`~/.dlor/cache/commands/<key>/{command.sh,sha256}`. The key covers the
repository, commit, recipe and script. The installer leaves all of these
data files alone. Steam's live IPC helper, Decky's VDF reader and the
desktop's store metadata cache are separate from the game launch path.

## Library migration

Back up the entire `~/.dlo` directory, including hidden files. Upgrade
Decky Launch Options and desktop together before either writes the new
format. Sign in to the intended Steam account first. Until migration,
the old unversioned `settings.json` has no account boundary.
Starting either client, viewing settings, listing backups or reading the
library from the game launcher does not assign that data. Decky can
initiate an automatic edit from an app page or menu. Both hosts check for a
missing launcher when you turn off the per-app **Disable** switch with
automatic management enabled for that app type. On desktop, opening
or reloading app details, changing launch options or choosing **Run** can
trigger [automatic Apply](decky-desktop-parity.md#desktop-automatic-apply)
for a game or opted-in shortcut that needs the launcher.

The first authenticated edit assigns the old profiles and history to
one account. This includes a catalog-only save, a required backup before
**Apply**, and deleting one or all backups. Migration can therefore
complete even if the subsequent Steam operation fails.

1. Under the `.dlo` lock, check the account and current settings, ensure
   the legacy and destination backup directories do not both contain data
   and check any installed launcher. Preserve the original unversioned
   settings byte for byte as `~/.dlo/settings.legacy.json`. A different
   existing rollback copy blocks migration.
2. Verify the account and settings before publishing the durable
   `~/.dlo/.settings-pending.json` journal. It records the new catalog
   and the account that owns both the profiles and old history.
3. Move `~/.dlo/backups/` into that account's folder, write its
   `settings.json`, then replace the global `settings.json`. Remove the
   journal last. A backup edit must wait for the move to finish.

If interrupted after the journal is published, reads honor the recorded
owner even before the move. The next writer retries the outstanding work.
Keep the journal intact. The rollback copy contains only the old settings.
For a full [rollback](decky-desktop-parity.md#migration-and-recovery),
restore the matching pre-upgrade directory, including history.

At launch, `run.py` checks Steam identity variables (`SteamID`,
`SteamID64` or `SteamAccountID`). With no such identity it can use
`loginusers.vdf` or an unambiguous `userdata` directory. Conflicting
identities or an unavailable account for version 2 cause the launcher
to pass through Steam's command. Avoid guessing from the app ID.

## Provisioning and recovery

[Decky](../main.py) imports [runner_install.py](../runner_install.py)
and reads the four packaged sources, accepting the Decky CLI's flattened
`defaults/` layout. [Tauri](../apps/desktop/src-tauri/src/runner.rs)
embeds the same installer and sources into the Linux binary and feeds the
assets to isolated system Python. Neither host executes installed scripts
to check their identity. A game needs no checkout, plugin, running desktop
app or network to apply local options.

- Decky prepares the bundle at plugin startup. A packaged Linux desktop
  provisions once at startup after single-instance arbitration. Managed
  edits and automatic or explicit **Apply** also check and provision it
  when required. Development startup and plain reads never provision.
  Browser preview cannot install into the real home. Provisioning does
  not edit Steam.
- Both apps lock the same `.dlo` directory for installation and settings
  saves. Stale settings and contended saves fail so the user can refresh.
  The installer checks ownership, permissions and file type before
  publication. New directories and launchers use mode `0700` and new
  Python files use `0600`. Identical working files keep their inodes.
- Exact legacy desktop and Decky delegates can migrate when their targets
  are missing or match known sources. The former uninstaller's pass-through
  wrapper requires the matching backup. Legacy `~/.dlo/desktop/` content
  and plugin paths are never deleted or rewritten. Unknown or newer
  scripts, customized delegates, redirected runtime files and unsafe
  directories stop provisioning. Inspect and preserve custom content before
  moving a conflicting file aside and restarting. Never force a downgrade.
- Stage updates beside their destinations, sync them, and publish
  dependencies before the DLO entry point. The installer retains previous
  files for rollback on publication failure. Each replacement is atomic.
  A hard stop during a multi-file upgrade can require inspection of the
  affected files and temporary links. When changing a runtime source, add
  exact prior identities to the migration checks and test both directions
  before shipping. Keep the preset opt-in guards in both Python paths.
- Removing Decky leaves both active launchers, settings, history and cache
  usable. Decky snapshots the library to `~/.dlo.backup`, retaining
  an earlier snapshot with a `.previous-<id>` suffix. Decky restores
  this snapshot only if the entire `~/.dlo` directory is missing.
  Desktop asks for recovery before creating a blank library over a
  backed-up configuration. This uninstall snapshot may already use
  version 2. Check its contents before using it for recovery.

## Recipe helpers and offline use

A recipe uses `~/.dlor/run <recipe> <script> [commit] -- %command%`.
The helper scripts are separate recipe content. A full lowercase commit
SHA permits offline reuse after a successful HTTPS acquisition and local
checksum verification. The checksum detects cache corruption and trusts
the original download. Omitting the pin requests the mutable `dev` branch
each time. The default repository is `Wurielle/decky-launch-options-recipes`
and `DLOR_REPOSITORY` can select an owner/repository fork. An unavailable
helper is logged and the game still starts. Review recipe commands before
enabling them.

Use Bash, system Python 3, GNU coreutils, util-linux `flock`, and `curl`
with HTTPS support for downloads. Individual recipes can have further
requirements.

## Flatpak Steam

The desktop app checks access without changing Flatpak permissions.
Steam needs to see the same `~/.dlo` as the desktop app, including
`run`, `run.py`, `shared.py`, the catalog, any pending journal and the
active account's `stores/steam/<account-id>/settings.json`. Read-only access
can run local options. Writing the debug log requires write access.
When the active command uses `~/.dlor/run`, also share `~/.dlor` with
write access for the recipe cache and logs. An unselected recipe in
the catalog does not require that extra permission.

In Flatseal, select **Steam** and add the needed paths under **Filesystem**
→ **Other files**. You can also use per-user
[Flatpak overrides](https://docs.flatpak.org/en/latest/flatpak-command-reference.html#flatpak-override).
The following commands grant Steam and its games read and write access
to the named folders. Run only the commands you need. For local options
without debug logging, use `~/.dlo:ro` in the first command.

```sh
flatpak override --user --filesystem='~/.dlo' com.valvesoftware.Steam
# Only for recipe helpers
flatpak override --user --filesystem='~/.dlor' com.valvesoftware.Steam
```

Fully exit Steam and restart it so the sandbox picks up the changes.
Closing the window can leave Steam running. Use **Refresh library** and
retry. These read-only queries report access for the next start. A live
session can still have the previous permissions.

```sh
flatpak info --file-access="$HOME/.dlo" com.valvesoftware.Steam
flatpak info --file-access="$HOME/.dlor" com.valvesoftware.Steam
```

Some Steam clients run inside a nested Steam Runtime. Steam passes
[launch options](https://github.com/ValveSoftware/steam-for-linux/issues/13012)
through its [launch service](https://github.com/ValveSoftware/steam-for-linux/issues/13031)
in the outer Steam Flatpak. The desktop app verifies the service's launch
bus name, user, app ID, parent mounts and library before probing there.
Direct clients use their own sandbox. With Steam closed, the app runs a
fixed check in the Steam Flatpak without launching Steam. The check never
executes game commands or installed launchers.

If the app cannot verify the running launch environment, fully exit Steam
and refresh the library before retrying. If Bash or Python 3 is missing in
the verified sandbox, update Flatpak Steam and its runtime. Installing an
interpreter only on the host does not supply it inside the sandbox.

## Verification

Run the following from the project root on Linux. Tests use synthetic
settings, commands and temporary homes. Keep the live Steam test ignored.

```sh
python3 -B main.tests.py
python3 -B tests.py
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --offline -j1 --lib runner:: -- --test-threads=1
```

Use the [storage fixtures](../apps/desktop/src-tauri/src/runner/storage_tests.rs)
and [Decky backend tests](../main.tests.py) to check first edits, backup
deletions, account switches and interrupted history moves. Check that a
second account cannot claim data already assigned by a pending journal.

The native tests embed the real plugin backend for a temporary flattened
package, stubbing only host dependencies. They exercise both install orders,
remove and reinstall the plugin, compare all four inodes, retain settings
and history, and launch a synthetic game through DLO and a verified DLOR
cache entry. The Python suite checks rollback after publication, legacy
wrapper repair, permission errors, conflicts and stale cross-client writes.

For package verification, extract the package in an offline private
namespace with an empty temporary home. Start the installed binary with
a private graphical session and compare the four installed files against
the sources above. Run those files in a fresh offline namespace with only
the system runtime and synthetic home available. Check a local command,
a failed cold download and a verified warm pin, preserving the game
arguments and checking both log paths. Never use a real library for this.
