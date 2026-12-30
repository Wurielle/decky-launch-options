# Launch Options desktop distribution

## Choose an installer

| x86-64 platform | Installer | Upgrade path |
| --- | --- | --- |
| Linux | `Launch-Options.AppImage` | In-app signed updates |
| Linux | `Launch-Options.deb`, `Launch-Options.rpm` | Upgrade through the package manager |
| Windows | `Launch-Options-setup.exe` (current user, NSIS) | In-app signed updates |
| Windows | `Launch-Options.msi` | Upgrade through Windows Installer or managed deployment |

Keep the AppImage executable at a stable, user-writable path. It needs a compatible
Linux runtime and FUSE for normal mounting. Linux also requires Bash, Python 3,
coreutils, curl and util-linux. The bundled [shared launchers](shared-linux-runners.md)
work without Decky. The installed app provisions them at startup.

Windows x64 uses WebView2. Both installers ship the same desktop executable
with [bundled Python and launchers](windows-python.md). The app provisions
them offline at startup. Managed Steam games switch to the launcher on a
managed edit or **Apply**. Windows non-Steam shortcuts keep direct commands.

Before the first [version 2 library migration](decky-desktop-parity.md#migration-and-recovery),
back up the entire `.dlo` directory and update all clients that use it,
including the Decky plugin on Linux. Reverting an installer alone does
not restore the old settings layout.

Use one installer type per machine and keep its location across upgrades. The
AppImage updates in place and login registration targets the image itself. The
Windows installer keeps the product identity and executable location. All formats
use `io.github.wurielle.launchoptions` for desktop preferences. An upgrade preserves
a previous opt-out from starting at login.

## Checks and installation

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

### Download a CI build

[Desktop CI](../.github/workflows/desktop.yml) runs for desktop and launcher
changes in pull requests and pushes to `main`. Linux compiles a debug app.
After the Windows checks pass, download `desktop-windows-x64-nsis` (current-user
setup) or `desktop-windows-x64-msi` from **Artifacts** on the workflow run.
Both installers include the [bundled runtime](windows-python.md). These test
builds are unsigned and have no in-app updates. CI does not publish them.

To build both installers locally on Windows x64, run this from the repository
root after installing dependencies.

```sh
pnpm --filter desktop tauri build --ci --target x86_64-pc-windows-msvc --bundles nsis,msi -- --locked
```

### Prepare a signed release

Desktop has its own version and release tags. Keep `apps/desktop/package.json`,
`apps/desktop/src-tauri/tauri.conf.json`, the Cargo package and its lockfile in
sync. The [release workflow](../.github/workflows/desktop-release.yml) accepts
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

## Publish manually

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
