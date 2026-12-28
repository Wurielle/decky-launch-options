# Launch Options desktop

## Desktop parity TODO

Track gaps against the [Decky plugin](../decky-plugin/src/). Match its behavior
and wording for equivalent actions. Use the `with-store` branch for recipe logs.

### High priority

- [ ] Offer a one-time **Apply** for an unmanaged app without turning on auto-management.
- [ ] Let users enable, edit and disable the per-app `%command%` override in **Advanced**.
- [ ] Add **Browse** to choose the override executable.
- [ ] Discover non-Steam shortcuts and show them in the library.
- [ ] Let users edit and save launch options for non-Steam shortcuts.
- [ ] Give non-Steam shortcuts a separate auto-management setting, off by default.

### Actions and feedback

- [ ] Add **Copy DLO command** on Linux to copy the literal `~/.dlo/run %command%` independently of the composed preview.
- [ ] Add **Copy to clipboard** to each backup’s action menu.
- [ ] Show “Loading backups...” and “Restoring backup...” while those operations are in progress.
- [ ] Explain in the **Inactive** warning that auto-management is off and the DLO command is missing from the app’s launch options.
- [ ] Show editor success notifications such as “Launch option added” and “Backup restored”.
- [ ] Add an action to open the [project README](../../README.md).

### Developer tools

- [ ] Add **Open run log** to view the runner’s latest log.
- [ ] Add **Browse recipe logs** to select and read a log file.
- [ ] Let users review and import the **Debug launch options** samples.
