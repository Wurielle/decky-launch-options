# Steam games and non-Steam shortcut regression suite

Run from the repository root with Node 24, the installed pnpm dependencies and Python 3. The full suite also uses Git, Bash and `python3` on PATH. On Windows, put Git Bash on PATH and set `$env:PYTHONUTF8 = "1"` for the changelog fixtures. The focused run accepts `PYTHON` as a Python executable path.

```sh
pnpm test
pnpm test:e2e
```

The first command includes the second suite. Both run locally without connecting to a Deck, changing Steam options or starting a game. The two-game tests drive the production app, recipe, backup and editor machines with in-memory Steam fields and persistence. The Python launcher resolves the command and environment. One override test also starts a temporary marker script with the current Node executable after checking the exact executable, arguments and environment. The [device run](steam-deck.md) separately checks the installed build, real Steam writes, launcher and title menus.

## Cross-game and recovery checks

- `workflows.test.mjs` checks that updating a global recipe preserves Portal's opt-out, deleting a selected value restores the current fallback, and removing the last MangoHud merge rule lets priority win until reimport.
- `shortcut.test.mjs` checks companion changes before and after manual Apply on Chrome with automation disabled. It also restores a previous Flatpak command from history, reopens the page, resolves arguments and verifies Revert.
- `tests/launch-options-lifecycle.test.mjs` checks a Steam Properties edit across reload, Portal's next library visit and Revert. Run it with `pnpm test` or invoke that file directly with Node's test runner.
- On with-store, `store.test.mjs` checks the two Reset actions on a preset, offline reuse of a cached universal preset on another game and deletion of a custom store while keeping imported choices.

Run `node --test tests/e2e/missing-override.mjs` separately to check launcher fallback. The test intercepts both execution attempts and expects the second to use Steam's original executable and complete argument list. It currently fails because the launcher retries the missing override. Neither executable starts. Keep this check separate from the passing suite until the launcher is fixed.

## Advanced tab

Run just these checks with `node --experimental-strip-types --test tests/e2e/advanced-*.test.mjs`. They use simulated Steam fields, Decky controls, file picker and clipboard. Use [the Advanced tab checklist](steam-deck.md#advanced-tab-checks) to verify native behavior.

- `advanced-commands.test.mjs` checks the displayed Current and Original values, Apply, Revert, Reset and per-game automation.
- `advanced-override.test.mjs` checks manual entry, quoted arguments, Browse cancellation and selection, saved paths, disabling and clearing, executable replacement and isolation between games.
- `advanced-backups.test.mjs` checks empty history, capture, copy, restore and modal closure. It cancels and confirms both deletion actions and verifies the other game's history survives.

### Advanced on Steam Deck

Run both commands as the Deck user from the checkout, with Node 24, Python 3, Steam Gaming Mode, Decky and local Steam CEF debugging on port 8080. The installed standard build under `~/homebrew/plugins/Launch Options` must be trusted and retain its Rollup component names. These checks use the installed files, so confirm the build revision before testing.

```sh
node tests/e2e/deck/advanced.mjs
node tests/e2e/deck/advanced.mjs --faults
```

The runner mounts the installed frontend in a detached Steam React tree using Decky controls. It drives tab and menu callbacks, opens the backup list, and calls the installed Python handlers in fresh processes with a private temporary home. It compares actual backup files with the UI across reloads. The override test runs the installed launcher with a guarded `/usr/bin/printf` command. The runner removes its temporary library on exit.

Steam launch fields, preferences, clipboard, picker responses, notification delivery and menu presentation are isolated. Use the manual run for native picker, clipboard, real Steam writes and game launches. The automated run does not take over the controller.

- The first run covers the normal workflows plus denied settings writes during Restore and denied deletions with readable history. It saves the same command twice, deletes the older entry and checks the surviving file identity after reopening. It verifies error feedback, retries, restored commands and the second game's files.
- The second run requires honest failure reporting for unreadable history and a refused backup write during Apply. It exits unsuccessfully if Show silently displays an empty list, Delete all claims success while files remain, or Apply silently skips a backup. A passing first run alone does not establish that these cases work.

## What to check after a change

- `shortcut.test.mjs` uses the real Steam adapter with simulated callbacks and a synthetic high-bit app ID. Check that Steam-only automation ignores Google Chrome, non-Steam automation and manual Apply each capture one exact Original, Flatpak arguments survive resolution, and Revert restores the quoted string.
- `launch-options-mutations.test.mjs` and `adapters.test.mjs` guard stale Revert acknowledgements and executable Bash expansions. These checks use inert strings and simulated replies.
- With-store tests cover recovery across chained and swapped dropdown names, conversions from standalone toggles, Off markers, reimport and untouched profiles. Verify commands before applying a preset and after reload.

| Area                              | Automated coverage                                                                                                                                                                                                                                                                                 |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Per-game choices                  | `handheld.test.mjs` applies Portal's original, restores a backup, reimports a recipe, corrects Quick Select twice and renames a dropdown across another game's save. Checks both commands, sensor order, Revert, Reset and opt-out.                                                                |
| Moving options and restoring data | `recovery.test.mjs` checks inherited and explicit choices after detaching a disabled value by hand or import. A separate rejected write and failed verification must preserve an observed restore through the next edit.                                                                           |
| Presets on with-store             | `preset.test.mjs` recovers a missing local fixture, applies it, deselects and reapplies, then reimports. Only Portal should receive the preset.                                                                                                                                                    |
| Steam lifecycle and API           | Parent suites `adapters`, `launch-options-lifecycle`, `launch-options-mutations`, `launch-sync-guards` and `settings-api` cover wrapper detection, VDF readiness, delayed replies, dismount, opt-outs, Original and API ordering.                                                                  |
| Persistence                       | `core-services`, `settings-recovery`, `settings-normalization`, `backup-persistence` and `backups` cover stale writes, external restores, read-only recovery, late replies, deletion order and history feedback.                                                                                   |
| Editing and imports               | Parent machine, editor, navigation, provider, manager and profile suites cover confirmation identity, failed-save replay, draft retention, capability gating, counts, reserved keys, global scope and stale menus. With-store also runs its catalog, preset, cache, cancellation and reset suites. |

The [deferred cases](deferred.md) are separate review probes. A passing automated run does not close them.

## Check actual launches

For each managed launch in the [run sheet](steam-deck.md), wait for a responsive menu. Before the next launch, confirm the timestamp is from this launch and append just the relevant fields to a private file on the Deck. Start with a new file for each run. Keep logs, screenshots and snapshots outside the checkout.

```sh
grep -E '^Timestamp:|^AppID:|^DLO_QA_|^[0-9]+: -novid$' "$HOME/.dlo/debug.log" >> "$HOME/handheld-launches.txt"
```

Run the verifier where the checkout and filtered file are available. Supply the actual stages in launch order. For the main run use the first command. The second covers a separate preset launch from the corrected profile followed by Hollow Knight.

```sh
node tests/e2e/verify-log.mjs ~/handheld-launches.txt setup control corrected renamed independent
node tests/e2e/verify-log.mjs ~/preset-launches.txt preset independent
```

Every stage requires one increasing timestamp, the correct AppID, exact QA markers and the expected count of intro flags. The verifier rejects extra QA variables, lost choices and duplicated arguments. It cannot prove the game responded or the controller worked. Record menu and exit results separately. The environment markers do not change actual graphics quality or FPS.
