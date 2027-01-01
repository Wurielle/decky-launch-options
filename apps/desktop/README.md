# Launch Options desktop

## Desktop parity

Follow [Decky and desktop parity](../../docs/decky-desktop-parity.md) for shared
requirements and accepted differences. See [desktop development](../../README.md#desktop-development)
for live editing prerequisites, read-only fallback and offline saves.

### Editing

- [x] Offer one-time **Apply** for an eligible unmanaged app with auto-management on or off.
- [x] Let users enable, edit and disable the per-app `%command%` override in **Advanced**.
- [x] Add **Browse** to choose the override executable.
- [x] Discover non-Steam shortcuts and show them in the library.
- [x] Let users edit non-Steam shortcuts offline or through a verified live client when supported.
- [x] Give non-Steam shortcuts a separate auto-management setting, off by default.

### Actions and feedback

- [x] Add **Copy DLO command** on Linux to copy the literal `~/.dlo/run %command%` independently of the composed preview.
- [x] Add **Copy to clipboard** to each backup’s action menu.
- [x] Show “Loading backups...” and “Restoring backup...” while those operations are in progress.
- [x] Show **Inactive** when the DLO command is missing even with auto-management on. Mention disabled management only when it is off and offer **Apply DLO command** for eligible apps.
- [x] Show editor success notifications such as “Launch option added” and “Backup restored”.

### Developer tools

- [x] Add **Open run log** to view the runner’s latest log.
- [x] Add **Browse recipe logs** to select and read a log file.

### Accepted exceptions

Two former desktop TODOs remain Decky-only by decision. Keep the **README.md**
action that opens the [project README](../../README.md) and the **Debug launch options**
sample review and import in Decky. Desktop still supports normal recipe review and import.
