# Steam Deck acceptance run · Portal and Hollow Knight

Confirm both games are installed on the Deck. Exercise the installed release candidate in Steam Gaming Mode with the Deck controls. Use Portal (400) as the game being customized and Hollow Knight (367520) as the independent control. Budget roughly 45–60 minutes per build. Repeat from the same clean baseline for standard and with-store, including the store section only on the latter.

**Player goal.** Set up Portal for quick handheld sessions, correct an accidental menu choice, and check that Hollow Knight still launches with its own preferences. Finish by restoring the original configuration.

| Build to install for the run | Local commit | Date, Steam channel, Decky version | Tester |
| ---------------------------- | ------------ | ---------------------------------- | ------ |
| Standard                     |              |                                    |        |
| With-store                   |              |                                    |        |

Keep one copy of this sheet per build outside Git. Run the [automated checks](README.md) first. Record the input method used. A scripted keyboard run leaves physical controller focus unverified.

## Before the first change

- Record candidate revision or package hash, Decky version, date, and Steam channel. Use the actual installed candidate, Steam's Play button and the production DLO launcher throughout. Connect power. Quit both games fully and wait for Steam Cloud to settle. Don't create or load a save.
- Before a plugin reload or any auto-managed page visit, preserve the current plugin package, the user’s DLO settings, original-command backup history, preferences, recipe stores, and the exact Steam launch strings for both games. Keep the snapshot private and separate from DLO's automatic backups. Record the original selected options on both games. If deploying over an active installation, protect any other managed Steam fields affected by the reload too.
- Use a restorable test library with no other commands active. Pick a unique prefix if any QA names already exist. Keep **Auto-manage Steam App Launch Options** and non-Steam automation off during setup. Use the two games only. If a custom wrapper or override is present, preserve it and isolate the test first. Never concatenate a second DLO command.
- **Every launch** starts with Play, reaches a responsive title menu, accepts controller navigation, and exits normally back to Play. Allow ordinary first-run setup to finish. Before another game launches, open Quick Access → Decky → Launch Options → bottom chevron → **Open run log**. Match the timestamp and AppID with the launch. Record only the relevant **Final Executable Args** and **Applied Environment Variables**, plus a menu screenshot if useful. Require both the fresh log and a responsive game menu for a managed launch. A stale log cannot pass a managed launch.
- Use the D-pad, A and B, shoulder buttons, and the on-screen keyboard as applicable. Throughout, check visible focus, scroll, returning from modals and reaching Play without a mouse. Wait for writes to settle before leaving a page. Record any failed save, missing control or blocked launch before recovery.

## Controller navigation

### UX-01 · Keep the same control focused across rows

Run this check separately on each screen from the walkthrough. Record the screen name and result for each.

- [ ] UX-01a · First screen — name and result __________
- [ ] UX-01b · Second screen — name and result __________
- [ ] UX-01c · Third screen — name and result __________

1. Find adjacent rows with the same arrangement of focusable controls. Use the D-pad to focus the leftmost control in the first row.
2. Press Down, then Up. After each press, check that the focus highlight moves exactly one row and stays on the leftmost control.
3. Move Right to the rightmost control and repeat Down, then Up. Focus must stay on the rightmost control in both rows.
4. Repeat for any intermediate controls. Count focusable controls from the left. The index must stay the same on every vertical move, including the return trip.

### UX-02 · Follow the moved item when reordering with the arrow buttons

1. Use a list with at least four items. Note the original order and focus the second item's **Move down** arrow.
2. Press A. The item moves to third place. Focus follows that same item and stays on **Move down**.
3. Keep pressing A without moving focus manually. Each press moves the same item one place down. At the bottom, **Move down** becomes disabled and focus switches to **Move up** on that item.
4. Press A again. The same item moves up one place. Focus follows it and stays on **Move up** until it reaches the top.
5. At the top, **Move up** becomes disabled and focus switches to **Move down** on that item. Press A once to return it to second place. Verify the original order and that **Move down** still has focus.

### UX-03 · Select Local after deleting the active group

1. Select a temporary group while another named group is available.
2. Delete the selected group and confirm the deletion.
3. Without pressing another button, verify that the deleted tab disappears, **Local** is selected, and the list shows the contents of **Local**.

## 1 · Keep my existing Steam options

1. In Steam Properties → General → Launch Options, set the temporary Portal field to `DLO_QA_ORIG=portal %command%` and Hollow Knight’s to empty. Launch each once as a baseline. Observe whether Portal shows an intro.
2. Open Portal → gear → **Launch Options** → **Advanced**. Verify the inactive-management warning and existing field. Apply once. Steam Properties should contain exactly the launcher shown by **Copy DLO command**. Local → **Original launch options** must retain the entire marker string. Hollow Knight’s field stays empty.
3. Show **Original launch options backups**. Locate the new Portal marker, copy it and compare privately. Edit Original to `DLO_QA_ORIG=edited %command%`, reopen, then restore the captured backup. Verify Portal Original is the initial marker again. Cancel deletion. Only exercise confirmed deletion on a disposable test row. Never clear real backup history.

### Advanced tab checks

Record each result separately. Use the same private snapshot and game profiles as the main run. Mark any skipped step as untested.

- [ ] **ADV-01 · Current and Original.** During step 2 above, compare **Current** with Steam Properties before Apply. After Apply, **Revert** should show the launcher as Current and the exact Portal marker as **Original**. Check that editing and restoring Original in step 3 updates only Original. When applying Hollow Knight in section 2, expect Current to change from `(empty)` to the launcher. Expect **Reset** with Original shown as `(empty)` instead of Revert. Reopen each page to check it still shows the right game.
- [ ] **ADV-02 · Manual override.** With both games closed, enable **%command% override** on Portal. Check that the input and **Browse** appear. Type the path to a known test executable, quoting paths with spaces. Reopen and compare the entire value. Cancel Browse and verify the input is unchanged. Disable the override, reopen and check that the input is hidden. Re-enable it and check that the saved path returns. Hollow Knight must retain its own settings.
- [ ] **ADV-03 · Browse and launch.** Select an executable with Browse and verify the path after reopening. For an actual override launch use only an approved, disposable test executable with an identifiable window and a normal exit. Verify that Play starts that target, the fresh Portal log shows its exact executable and arguments, and closing it returns Steam to Play. Clear the path, disable override and reopen. Check that the next normal Portal launch uses the game executable. Keep the extra launch separate from the main log comparison.
- [ ] **ADV-04 · Delete one backup.** On a disposable test history with at least two distinct commands, cancel deletion and reopen **Show**. Both must remain. Confirm deletion of one row and reopen. Only that row should disappear. Check that Current and Original have not changed.
- [ ] **ADV-05 · Delete all and empty state.** Only use an isolated history containing exclusively test entries. Keep a second game's test backup as a control. Cancel **Delete all** and verify every row remains. Confirm it for the first game, then reopen **Show**. Expect “No original launch options backups found for this app.” Reopen the second game's backups and verify its entry remains. Compare both games' Current and Original values with their pre-deletion values.

## 2 · Set up a handheld profile

From **Manage launch options**, start a New option and back out before **Add launch option**. Confirm no row was created. Build the controls below through the manager and Portal's Add action. For a faster repeat, import [the handheld recipe](handheld.json) twice, verify seven unique options and one merge rule, then create QA 30 manually. All are local unless marked global. Use Advanced for Group, Value ID, Value Name, Fallback and Priority. The QA environment variables are passive labels visible in the launcher log. Check selections in the log. Actual FPS is unaffected.

| Name           | On command                         | Configuration                                                                                                                              |
| -------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| QA Skip intro  | `%command% -novid`                 | Portal only. Leave Off blank. [Valve documents the Source startup option](https://help.steampowered.com/en/faqs/view/7d01-d2dd-d75e-2955). |
| QA Overlay     | `DLO_QA_OVERLAY=on %command%`      | Off command `DLO_QA_OVERLAY=off %command%`. Group QA Handheld.                                                                             |
| QA Quality     | `DLO_QA_QUALITY=default %command%` | ID `qa-quality`, value Default, fallback on.                                                                                               |
| QA Quality     | `DLO_QA_QUALITY=low %command%`     | Same ID, value Low.                                                                                                                        |
| QA FPS         | `DLO_QA_RATE=60 %command%`         | ID `qa-fps`, value 60, global.                                                                                                             |
| QA 30          | `DLO_QA_30=enabled %command%`      | Standalone global toggle with no Value ID. Cancel the global confirmation first, then accept once.                                         |
| QA Sensors CPU | `DLO_QA_SENSORS=cpu %command%`     | Group QA Handheld, priority 0.                                                                                                             |
| QA Sensors GPU | `DLO_QA_SENSORS=gpu %command%`     | Group QA Handheld, priority 10.                                                                                                            |

1. Under **Manage env. variable merges**, add or verify `DLO_QA_SENSORS` with delimiter `,`. Reopen it and verify both fields. Toggle **Show commands**, **Enable hierarchy display** and alphabetical/active sorting. Check that rows, active counts, global/local tabs and QA Handheld reflect the choices without changing them.
2. On Portal, enable Skip intro, Overlay, CPU and GPU. Turn QA 30 off on Portal only. Leave Quality and FPS inherited. Launch Portal. Expect `400`, `-novid` once, `ORIG=portal`, `OVERLAY=on`, `QUALITY=default`, `RATE=60`, `SENSORS=cpu,gpu`, and no `30` marker. All names in this shorthand have the `DLO_QA_` prefix. If the baseline intro was visible, it should now be skipped.
3. Apply DLO manually on Hollow Knight. Launch. Expect `367520`, `OVERLAY=off`, `QUALITY=default`, `RATE=60`, `30=enabled`, no Portal original, no sensors and no added `-novid`. Return to Portal and verify its choices are still intact.

## 3 · Correct a mistake, then rename a dropdown

1. **Quick Select twice.** From Manage launch options, edit the individual QA 30 definition. In the same editor use Value ID → Quick Select to pick `qa-quality`, then immediately correct it to `qa-fps`. Do not close the editor or manually reselect any game defaults between picks. Reopen both games' Launch Options. Portal must retain Quality Default and FPS 60. Hollow Knight must also retain FPS 60 and its own local choices. Reopen Portal and launch it. Verify `RATE=60` and `QUALITY=default` survived, with no `30` marker. A blank FPS picker or missing 60 is a failure even if the game starts.
2. **Live rename.** On Portal select Low, leaving Hollow Knight on Default. From Portal's game-page dropdown menu choose Edit for the **shared** QA Quality row. Clear the Value ID, type `qa-render` in the same field and leave it. Verify one dropdown with both values remains, Low on Portal and Default on Hollow Knight. If a test companion is available, repeat while it saves an unrelated QA toggle on Hollow Knight between clearing and typing without stealing focus. Verify both the unrelated save and the two values after reload. Otherwise mark that exact overlap untested.
3. Move a value up and back. Duplicate a disposable value, edit its label, cancel removal, then remove just that copy. Repeat duplicate/cancel/remove on a disposable standalone option. Rename QA Handheld to QA Deck and cancel group deletion. Check the same local selections follow the renamed tab.
4. Turn Skip intro and Overlay off on Portal. Set GPU priority to `-10` and blur. With both games closed, reload the candidate once through Decky if available. Reopen and verify the saved choices and exactly one launcher in each Steam field. Launch Portal, then Hollow Knight, recording each log before the next launch. Portal should now have `QUALITY=low`, `SENSORS=gpu,cpu`, `OVERLAY=off`, `RATE=60`, and no added `-novid`. Hollow Knight should have Default, 60 and no sensor contribution.

### Separate detach and move check

Repeat on a disposable copy of the test library so the remaining launch expectations stay unchanged. Set up a second dropdown with a global value and one sibling. Turn that dropdown Off on Portal and Hollow Knight. Give Hollow Knight an explicit 90 choice in QA FPS while Portal inherits 60. Edit just the second dropdown’s global value, clear its Value ID, leave the field and reopen. Assign that same value to QA FPS and reload. Portal must still inherit 60, Hollow Knight must keep 90 and neither should activate the original sibling. Repeat via two reviewed imports with the same stable option ID. Return to the test library before continuing.

## 4 · Optional integrations and recovery

- **Recipe review on either build.** If the companion recipe importer is installed, preview a trusted test recipe with a single local toggle and no global flags. Cancel once and verify no new row. Reopen, review the exact On and Off commands, import, then import the same stable ID again. Expect one row and no change to either game's choices. Delete only the test entry. Mark unavailable if no trusted test recipe or importer is installed.
- **With-store.** Open recipe store, search, clear the search and refresh. Review then cancel an import. For the automated log comparison, start from Portal’s corrected profile before the rename and use a QA preset adding only `DLO_QA_PRESET=portal %command%`. With a trusted QA store offering that Portal or universal preset, open Presets → Refresh presets, review a missing reference, cancel and confirm nothing changed. Repeat and accept the reviewed import, then Apply preset. Verify the check mark, its removal after deselecting a required item, and restoration by reapplying. Launch Portal and verify the expected QA marker. Hollow Knight and existing global preferences must remain unchanged. Re-import once and check for duplicates. Browse recipe logs if one exists. If no suitable catalog exists, mark these steps unavailable. Do not execute arbitrary community commands.
- **Advanced.** Confirm the override is disabled after ADV-02 and ADV-03. If a non-Steam shortcut already exists, confirm the independent automation switch leaves it untouched during Steam-only testing.
- **Automation.** With automation off and no games running, use Portal Revert to restore the marker and Hollow Knight Reset to return to empty. Reset is expected only for a bare DLO command with no Original. Set Hollow Knight’s app-level automation opt-out. Enable Steam automation, revisit Portal and Hollow Knight, and inspect Steam Properties. Portal should regain one DLO launcher and retain its marker. Hollow Knight should stay empty. Disable automation before the final Revert. Verify Portal has the original marker and Hollow Knight has an empty field.

## 5 · Google Chrome as a non-Steam shortcut

1. Use an existing Google Chrome Flatpak shortcut. Record its own Steam ID, exact Target, Start In and quoted Launch Options before any changes. Verify that Chrome is closed and the live field agrees with the saved shortcut. Include its DLO profile and history in the private snapshot. If absent or unverifiable, record the check as blocked.
2. With the shortcut unmanaged and only Steam automation enabled, visit Chrome. The field must remain byte-for-byte unchanged. Disable automation and manually Apply. Confirm that Original and the backup preserve the Flatpak arguments including `@@u` and `@@` in order. Never use a Steam game's ID for the shortcut.
3. Use a disposable Chrome-only option with a unique temporary user data directory, first-run prompts disabled and an offline blank page. Keep all personal profile paths out of the fixture. Verify the resolved Flatpak invocation before starting. Launch from Steam, check the fresh AppID and argument order in the run log, verify the isolated browser window responds, then close it normally. Do not interact with personal tabs.
4. Revert and compare the entire field, including quotes. With Steam automation off, enable only non-Steam automation for the candidate, revisit Chrome and confirm one managed field. Verify neither game changed. Disable automation, Revert, and verify both Steam and the saved shortcut. Restore all three apps and remove temporary browser data.

## 6 · Leave the Deck as found

Exit the games. With automation disabled, restore the original package, library, history, store configuration, override values and preferences using the protected snapshot and normal plugin lifecycle. Reconcile both Steam fields to the exact pre-test strings, including empties. Leave automation off through the final game launches to avoid changing restored fields. Verify both games' selections and Steam fields after reopening, no QA rows or merge rules remain, and the original managed apps are unchanged. Launch both once under the original configuration and confirm normal exit. If the restored configuration used an override, check its target before pressing Play. If a step fails, stop new launches and recover the baseline before resuming. Restore automation last, away from both game pages. Compare both fields, library, history, plugin, debug log and preferences to the snapshot before deleting the private test directory.

## Result sheet

For each managed launch, note the timestamp, AppID, relevant arguments and only the QA variable values. The launch passes when the choices match, the title menu responds to the controller, and exiting returns Steam to Play. Use **Pass**, **Fail**, **Blocked** or **Not run**. If the baseline intro never appears, use the presence and subsequent removal of `-novid` as evidence for that argument.

| Checkpoint                           | Expected result                                                                                                               | Actual / log time | Menu / exit | Result |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ----------------- | ----------- | ------ |
| Portal baseline                      | Starts with the original marker. Note intro behavior.                                                                         |                   |             |        |
| Hollow Knight baseline               | Starts with an empty Steam field.                                                                                             |                   |             |        |
| Portal after setup                   | Original marker, intro skipped, overlay on, default quality, 60, CPU then GPU                                                 |                   |             |        |
| Hollow Knight control                | Overlay off, default quality, 60 and standalone 30 marker. No Portal arguments.                                               |                   |             |        |
| Portal after correcting Quick Select | Default quality and 60 retained. No 30 marker.                                                                                |                   |             |        |
| Portal after rename and reload       | Low quality, 60, overlay off, GPU then CPU, no added intro flag                                                               |                   |             |        |
| Hollow Knight after reload           | Default quality, 60, overlay off, no sensors or 30 marker                                                                     |                   |             |        |
| Separate detach and move             | Portal retains 60, Hollow Knight retains 90, old group stays off                                                              |                   | —           |        |
| Portal preset if available           | Only approved changes in addition to the prior profile                                                                        |                   |             |        |
| Google Chrome shortcut               | Steam-only automation ignores Chrome. Apply preserves Flatpak arguments. Isolated window opens and Revert restores the field. |                   |             |        |
| Automation and recovery              | Portal reapplies once. Hollow Knight stays opted out. Revert and Reset restore the correct fields.                            |                   | —           |        |
| Portal after cleanup                 | Original field and choices restored                                                                                           |                   |             |        |
| Hollow Knight after cleanup          | Original field and choices restored                                                                                           |                   |             |        |
| Final snapshot check                 | Previous plugin, history, preferences and all other managed fields intact. No test entries left.                              |                   | —           |        |

Record any failure with the last input, the expected and actual choices, and whether it persisted after reopening. Do not mark an unexercised integration as passed.
