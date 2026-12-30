# Bundled Python for Windows x64

The desktop executable contains CPython and the DLO and recipe launchers.
Installing or repairing the runtime works offline. Users need no separate
Python, PowerShell, Bash or package manager. Fetching a new recipe is a
separate operation. Linux and Decky keep their existing launchers.

## Build

Use the usual desktop build prerequisites on Windows x64, including Rust
MSVC, the Windows SDK, Node and pnpm. Run these commands from the repository
root in a developer command prompt.

```bat
pnpm install --frozen-lockfile
pnpm --filter desktop tauri build --bundles nsis -- --locked
```

[The build helper](../apps/desktop/src-tauri/windows_python.rs) runs for
Windows x64 targets only. It downloads the official
[CPython 3.14.11 Windows x64 embeddable ZIP](https://www.python.org/ftp/python/3.14.11/python-3.14.11-embed-amd64.zip)
with `curl.exe` and caches it in Cargo's `OUT_DIR`. The
[Python release page](https://www.python.org/downloads/release/python-31411/)
lists its SHA-256 digest.

```text
52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964
```

For offline builds, prefetch the normal desktop build dependencies and
point `DLO_WINDOWS_PYTHON_ZIP` at a local copy of that ZIP outside the
checkout. Set it before invoking Cargo or Tauri. Cargo's `--offline` alone
only controls Cargo's own downloads.

```bat
set "DLO_WINDOWS_PYTHON_ZIP=C:\cache\python-3.14.11-embed-amd64.zip"
cargo test --locked --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib windows_runtime::tests
```

A missing explicit file or any digest mismatch fails the build. Replace
the damaged copy with the official ZIP. Both the automatic and explicit
paths verify the bytes before extraction with Windows' `tar.exe` (bsdtar).
No binary belongs in Git. Cargo rebuilds when the archive or launcher
sources change.

## Installed files and recovery

The [runtime installer](../apps/desktop/src-tauri/src/windows_runtime.rs)
only writes files when called. Its readiness check reads the files without
executing them. Paths below are relative to the Windows profile.

- `.dlo/python/` contains the distribution, including `LICENSE.txt`.
  `python314._pth` lists `python314.zip`, `.` and `..` in that order. This
  makes `.dlo/shared.py` importable with site initialization disabled.
- `.dlo/run.cmd` and `.dlor/run.cmd` invoke their adjacent `run.py` with
  the same bundled `python.exe -IB`.
- The [shared catalog, account profiles and backups](decky-desktop-parity.md#account-storage),
  logs and recipe caches are separate from these installer-managed files.

Startup can upgrade a recognized launcher without migrating the library.
The first compatible settings save for an older Steam account copies its
profiles into `.dlo/stores/steam/<account-id>/settings.json` and uses the
shared catalog in `.dlo/settings.json`. Keep the old
`.dlo/accounts/<account-id>/settings.json` for recovery. The account's
history can move separately, so back up the entire `.dlo` folder before
upgrading. A [catalog conflict](decky-desktop-parity.md#migration-and-recovery)
requires reconciling the definitions. Reinstalling Python cannot resolve it.

The installer repairs missing files and preserves custom files. It
rejects redirected directories, linked files, unexpected files in the
interpreter directory and packages or bytecode caches that could
override `shared.py`. If setup reports a conflict, review and back up the
affected file before moving it aside and retrying. Keep the profile's
settings and backups in place.

## Updating the bundle

Before changing launcher assets or the Python pin, retain the previous
release's affected lines from `OUT_DIR/windows-assets.sha256` in
`windows_runtime.rs` under `PREVIOUS`. Each line pairs a SHA-256 digest
with the exact installed path. Keep the prior `.dlo/run.py` digest so
existing launchers can read the new storage layout after upgrade.
The installer only replaces recognized versions and stages all
changes before publishing the entry points. Interrupted installs can be
retried.

For a new CPython release, update the URL, filename and official digest,
check the extracted file list, license and `._pth` filename, and update
the tests and this guide. A change to the set of filenames also requires
an explicit migration for retired files. Run the Windows tests above with
an isolated profile. They check import isolation, both launchers, repairs,
known upgrades and conflicts without using Steam or a live library.
