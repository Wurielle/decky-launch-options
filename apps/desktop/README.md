# Launch Options desktop

## Desktop parity

Follow [Decky and desktop parity](../../docs/decky-desktop-parity.md) for shared
requirements and accepted differences. See [desktop development](../../README.md#desktop-development)
for live editing prerequisites, read-only fallback and offline saves.

### Editing

- [x] Apply a missing launcher when users open or reload details, choose **Run** or edit launch options for [eligible games and Linux shortcuts](../../docs/decky-desktop-parity.md#desktop-automatic-apply). Keep Windows shortcuts on direct arguments.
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
- [x] Wait for pending saves and required Apply before **Run** from the grid, list or details. Stop the launch on failure.
- [x] Keep automatic success silent. Show **Inactive** with **Apply DLO command** if the verified command is still missing after automatic work settles. Mention disabled management only when it is off.
- [x] Show editor success notifications such as “Launch option added” and “Backup restored”.

### Developer tools

- [x] Add **Open run log** to view the runner’s latest log.
- [x] Add **Browse recipe logs** to select and read a log file.

### Accepted exceptions

Two former desktop TODOs remain Decky-only by decision. Keep the **README.md**
action that opens the [project README](../../README.md) and the **Debug launch options**
sample review and import in Decky. Desktop still supports normal recipe review and import.
