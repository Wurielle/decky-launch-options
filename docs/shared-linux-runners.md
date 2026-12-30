# Shared Linux launchers

A Linux desktop installation can manage games without Decky. Both apps use
the same files for the same OS user. The Steam launch field remains exactly
`~/.dlo/run %command%`. The composed command is a preview. Windows keeps its
direct-write workflow.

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
The two Python sources also match that revision. See [LICENSE](../LICENSE).
The Bash entry point replaces the old plugin-directory and desktop-only
delegates. It invokes `/usr/bin/python3 -EsSB` on the shared script, using
only the standard library and the adjacent helper.

Both clients read and write `~/.dlo/settings.json` and
`~/.dlo/backups/<app-id>/*.txt`. The current launch log is
`~/.dlo/debug.log`. DLOR writes timestamped logs in `~/.dlor/logs/run/`
and caches pinned recipe helpers under
`~/.dlor/cache/commands/<key>/{command.sh,sha256}`. The key covers the
repository, commit, recipe and script. The installer leaves all of these
data files alone. Steam's live IPC helper, Decky's VDF reader and the
desktop's store metadata cache are separate from the game launch path.

## Provisioning and recovery

[Decky](../main.py) imports [runner_install.py](../runner_install.py)
and reads the four packaged sources, accepting the Decky CLI's flattened
`defaults/` layout. [Tauri](../apps/desktop/src-tauri/src/runner.rs)
embeds the same installer and sources into the Linux binary and feeds the
assets to isolated system Python. Neither host executes installed scripts
to check their identity. A game needs no checkout, plugin, running desktop
app or network to apply local options.

- Decky prepares the bundle at plugin startup. A packaged Linux desktop
  provisions once at startup after single-instance arbitration. A managed
  edit or one-time **Apply** also checks and provisions it when required.
  Development startup and page reads never provision. Browser preview
  cannot install into the real home. Provisioning does not edit Steam.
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
  usable. Decky still snapshots the library to `~/.dlo.backup`, retaining
  an earlier snapshot with a `.previous-<id>` suffix. Decky restores a
  missing library from this backup. Desktop asks for recovery before
  creating a blank library over a backed-up configuration.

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
requirements. Flatpak Steam must see the same two directories and have
access to the interpreters and scripts. Managed saves check both mounts
and access without changing sandbox permissions.

## Verification

Run the following from the project root on Linux. Tests use synthetic
settings, commands and temporary homes. Keep the live Steam test ignored.

```sh
python3 -B main.tests.py
python3 -B tests.py
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --offline -j1 --lib runner::tests:: -- --test-threads=1
```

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
