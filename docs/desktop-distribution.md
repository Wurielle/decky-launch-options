# Launch Options desktop distribution

## Choose an installer

Choose a version on [GitHub Releases](https://github.com/Wurielle/decky-launch-options/releases)
and expand **Assets**. Regular plugin and desktop downloads share one version.
The table uses `v1.19.0` as an example.

| x86-64 platform | Filename | Installation |
| --- | --- | --- |
| Windows | `launch-options-setup-1.19.0-windows-x64.exe` | Current user (NSIS) |
| Windows | `launch-options-setup-1.19.0-windows-x64.msi` | Windows Installer or managed deployment |
| Linux | `launch-options-1.19.0-linux-x64.appimage` | Make executable with `chmod +x` |
| Linux | `launch-options-1.19.0-linux-x64.deb` | Debian package manager |
| Linux | `launch-options-1.19.0-linux-x64.rpm` | RPM package manager |

Download `sha256sums` alongside the package. Run `sha256sum -c --ignore-missing sha256sums`
on Linux or compare `Get-FileHash .\launch-options-setup-*-windows-x64.*` with
the corresponding lines in PowerShell. Checksums detect corruption but cannot
authenticate the publisher. These packages and [CI builds](#download-a-ci-build)
are unsigned. Your OS may warn or block installation.

Upgrade manually. Choose **Quit** in the tray menu or close the window if
the tray is unavailable. Then run the same Windows installer type, upgrade
the deb or rpm with your package manager, or replace the AppImage at the
same path and make it executable again. There are no in-app update checks.

Keep the AppImage executable at a stable, user-writable path. It needs a compatible
Linux runtime and FUSE for normal mounting. Linux also requires Bash, Python 3,
coreutils, curl and util-linux. The bundled [shared launchers](shared-linux-runners.md)
work without Decky. The installed app provisions them at startup.

Windows x64 uses WebView2. Both installers ship the same desktop executable
with [bundled Python and launchers](windows-python.md). The app provisions
them offline at startup. Windows non-Steam shortcuts keep direct commands.

Installing or starting the desktop app leaves Steam launch options alone.
With [automatic management](decky-desktop-parity.md#desktop-automatic-apply)
enabled, opening or reloading app details, selecting launch options or
choosing **Run** can install a missing launcher command for an eligible
game or Linux shortcut. This can be the first save that migrates a library.

Before the first [version 2 library migration](decky-desktop-parity.md#migration-and-recovery),
back up the entire `.dlo` directory and update all clients that use it,
including the Decky plugin on Linux. Reverting an installer alone does
not restore the old settings layout.

Use one installer type per machine and keep its location across upgrades. The
AppImage can be replaced in place and login registration targets the image itself. The
Windows installer keeps the product identity and executable location. All formats
use `io.github.wurielle.launchoptions` for desktop preferences.

On upgrade from a version with **Show tray icon**, **Start minimized**
defaults on even if the old switch was off. Your **Close to tray** and
**Start at login** choices stay the same. If the installer starts the app,
choose **Open Launch Options** from the tray or launch the app again.
Without a tray, use the taskbar or dock. Turn off **Settings → Start minimized**
to open the window on future starts. The tray icon stays available either way.

## In-app updates for signed releases

The separate signed channel uses `Launch-Options.AppImage` and
`Launch-Options-setup.exe` for in-app updates. Upgrade `Launch-Options.deb`,
`Launch-Options.rpm` and `Launch-Options.msi` through the package manager
or Windows Installer.

A configured AppImage or NSIS build checks at startup and every 24 hours while
running. In Settings, turn off **Check for updates automatically** to opt out.
**Check for updates** also works manually. To defer, leave the offer alone.
**Install and restart** finishes pending saves before downloading and verifying
the offered version. Retry a failed check or install in Settings. A failed
verification leaves the existing installation in place.

The native [Tauri updater](https://v2.tauri.app/plugin/updater/) accepts only a
newer version from the desktop feed, the expected versioned GitHub asset URL and
a signature bound to the advertised version. The webview can request a check or
accept the current offer by version. It cannot supply an installer or URL.
Development, debug, browser, unconfigured, extracted and managed packages have
no in-app update controls.

## Build and verify

### Regular releases

The [tag workflow](../.github/workflows/tag-release.yml) applies the semantic
release version to the root plugin package, desktop package, Tauri configuration,
Cargo manifest and app entry in the Cargo lockfile. Verify the tagged checkout
with `node apps/desktop/release/version.mjs check v1.19.0`, substituting the
actual tag. The [release workflow](../.github/workflows/release.yml) rejects a
mismatch before publishing. The `v1.9.x` compatibility line remains plugin-only.

Stable tags and prereleases such as `v1.20.0-alpha.1`, `v1.20.0-beta.2` and
`v1.20.0-rc.3` use the same release path. The app and filenames retain the full
version. For example, deb and rpm use `1.20.0~rc.3` internally so the stable
package upgrades the prerelease. Linux prerelease builds require `dpkg-deb`
and `dpkg`. MSI uses the numeric version `1.20.0`, so switching between
prereleases or to stable may require uninstalling and reinstalling.

Desktop CI runs with read-only permissions. Once the regular plugin upload
and both platform checks succeed, the release job verifies both manifests
and attaches the five installers and a combined `sha256sums` to that same
release. The stable `-with-store` plugin build runs independently. Its failure
does not block desktop uploads. This workflow creates no desktop tag or update feed.

If publication stops partway through, rerun the failed upload job with the
same build artifacts. It checks the tag commit and release ID, skips matching
assets and refuses conflicts. Investigate any conflicting files before retrying.
The checksum file uploads last. Desktop failures leave the plugin release intact.

### Download a CI build

[Desktop CI](../.github/workflows/desktop.yml) builds test packages for relevant
pull requests and pushes to `dev` or `main`. Sign in to GitHub and open a
[Desktop run](https://github.com/Wurielle/decky-launch-options/actions/workflows/desktop.yml)
for a revision you trust. Check the source branch and commit, especially on pull
requests. After the platform checks pass, extract the ZIP under **Artifacts**.

The ZIP name includes the shared version and the PR head or pushed commit.
`launch-options-<version>-windows-x64-unsigned-<sha>.zip` includes the two
Windows installers. `launch-options-<version>-linux-x64-unsigned-<sha>.zip`
includes all three Linux packages. Each ZIP includes a platform-specific
`sha256sums` and uses the same [filenames and verification](#choose-an-installer)
as a regular release. Pull requests and branch pushes only produce test artifacts.
Different CI commits may share a version. An installer may require reinstalling
that version.

To reproduce the host's unsigned packages from a clean x64 checkout, install
the workflow dependencies and run this from the root. The output directory
`apps/desktop/dist-unsigned/` must be absent before each build.

```sh
node apps/desktop/release/artifacts.mjs unsigned
```

### Prepare a signed release

The separate [signed workflow](../.github/workflows/desktop-release.yml) accepts
`desktop-vX.Y.Z` tags only. It also supports manual dispatch on such a tag. Use
a protected tag and review the exact code that will run before approving the
`desktop-release` environment.

1. Configure that environment with the Tauri signer's base64 public key as
   variable `TAURI_SIGNING_PUBLIC_KEY`. Store the corresponding encrypted key
   contents and passphrase as secrets `TAURI_SIGNING_PRIVATE_KEY` and
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Keep an offline backup. Losing the
   signing key requires a manually distributed replacement installer. Never
   put private keys in the repository or a build artifact.
2. Build from a clean checkout with frozen pnpm dependencies and locked Cargo
   dependencies. Release builds use Ubuntu 24.04 and Windows Server 2022 x64,
   Node 24.13.0, the repository's pinned pnpm and Rust 1.101.0. Install the
   Linux dependencies listed in the workflow or the MSVC C++ build tools on
   Windows. The workflow runs
   `node apps/desktop/release/artifacts.mjs build` on each host with the public
   key and matching `GITHUB_REF_NAME`. Ordinary local Tauri builds omit update
   configuration.
3. Only the signing step receives the private credentials. It runs
   `node apps/desktop/release/artifacts.mjs sign` and uses Tauri's
   `--app-version` for the raw AppImage or NSIS installer. Each host verifies
   its real package with the same public key. The assembly job merges both
   artifact sets under `apps/desktop/dist-release/` and runs
   `node apps/desktop/release/artifacts.mjs manifest` to produce `latest.json`
   and `SHA256SUMS`. Missing credentials or invalid signatures fail the build.
   Updater signing is separate from Windows Authenticode and Linux repository
   signing. Apply any OS signatures before signing update payloads.

For a local test with disposable keys, run these from the root after installing
dependencies. No release credentials or networked feed are needed for the test.

```sh
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib desktop::
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib verifies_and_installs_only_the_signed_fixture -- --ignored
```

## Publish a signed release manually

CI has read-only repository permissions and uploads workflow artifacts only.
A maintainer should check the combined artifact with `sha256sum -c SHA256SUMS`,
test both installers in clean environments and review the
[Windows checks](windows-shortcut-validation.md).

1. Create a GitHub release for the verified desktop tag. Disable **Set as the
   latest release** to preserve Decky's `v*` channel. Upload the assembled files
   with their exact names and confirm both versioned download URLs work publicly.
2. Reserve a separate, non-latest `desktop-updates` release with a replaceable
   `latest.json` asset. Publish the verified manifest there last. Confirm
   `https://github.com/Wurielle/decky-launch-options/releases/download/desktop-updates/latest.json`
   serves that JSON without authentication. This channel requires mutable assets
   on that one release. If repository policy prohibits this, configure a dedicated
   HTTPS feed in both the build script and native allowlist before shipping.
3. Test an upgrade from the previous signed version, including user-deferred
   installation, restart, the existing launcher and Start at login. To withdraw
   an offer, restore the previous verified manifest. Already updated clients
   need a newer signed fix. Never reuse a version or disable verification.
