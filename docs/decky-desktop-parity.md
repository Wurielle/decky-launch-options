# Decky and desktop parity

Keep features, behavior, defaults, workflows and wording in sync **in both
directions**. The [accepted differences](#accepted-differences) take
precedence. Only an explicit user decision changes them. Treat bugs,
missing actions and untested paths as separate findings.

Use the [shared core](../packages/launch-options-core/src/) and compare both
[Decky](../apps/decky-plugin/src/) and [desktop](../apps/desktop/src/app/).
For Recipe store, Presets and recipe logs, use `origin/with-store` (audited at
`d7a7e5f`). The plugin in this tree has Active and lacks the Store and Presets
pages. The requirements below supersede older reference behavior. Tests for
backup recovery, selection confirmation and preset author placement used a
separate patch to that revision. Verify upstream and deployed builds separately.

## Required behavior

### Options and groups

- Put **Home tab** immediately above **Sort launch options**. Offer
  **Local** first (the default, including for older preferences), then
  **Active**. Save changes immediately in each host's UI preferences.
  Use the choice when opening an app's launch options. Leave the current
  tab alone when the preference changes. Switching tabs manually keeps the
  saved home tab. Neither action changes launch options.
- Default to **Global - Active** sorting, hierarchy on,
  commands hidden, automatic management on for Steam apps and off for
  non-Steam shortcuts. Keep per-app opt-out independent.
- Keep option and environment variable merge managers, explicit adds,
  autosaved edits, global selection warnings and per-app overrides aligned.
  Give **Group** and **Value ID** separate text and **Quick select** controls.
  Offer all existing choices. **None** clears the field. Show
  **Requires explicit selection** on restricted dropdown rows.
  Disable fallback and explain why in the editor.
- **Edit group** requires **Save**, then a second **Save** to confirm the
  rename, merge into an existing group or ungroup by leaving the name blank.
  Canceling review keeps the desktop draft. Enter in the field, Escape,
  dismissal and window close never commit it. Keep failed drafts for retry.
- Match removal prompts in the list and editor. Use
  `Do you want to remove the "Name" launch option?`,
  `Do you want to remove the "Value" dropdown value?` or
  `Do you want to remove 2 launch options?` with the actual name or count
  and correct singular or plural.

On **Active** and **Hidden**, show the group in smaller, muted text above
the option name. Ungrouped options have no extra line.

#### Hidden launch options

- **Hide** in a row's action menu hides the whole control. Show **Hide with children**
  for parents. Use the full source hierarchy even when the view is flat or filtered.
  Save immediately, leaving profiles and hierarchy preferences intact.
- Keep **Hidden** last on Decky. Follow the [desktop group order](#accepted-differences)
  on desktop. Show one row per hidden control,
  with **Unhide** for just that row. When a hidden control has hidden descendants,
  place **Unhide with children** before **Unhide** so **Unhide** stays at the
  right edge of every row. **Unhide with children** restores the whole tree in
  one edit, even through visible intermediate rows or with hierarchy off.
  Show `No hidden launch options.` when empty.
  A failed change uses **Failed to save launch options** and restores the previous list.
  A stale menu reports `Launch options changed. Review them and try again.`
- In the shared catalog, `hiddenLaunchOptions` holds `option:<id>` for switches and
  `value:<valueId>` for dropdowns. Imports update definitions without changing these
  keys. Skip hidden choices in preset review and application, selection APIs,
  activity counts, previews and launcher composition, including Off commands.

#### Editor feedback

Use the saved name or the confirmed removal count in each success toast.
For a single dropdown value, use its value name. Keep names unquoted.

| Trigger | Title | Body |
| --- | --- | --- |
| Add a launch option | `Launch option added` | `{name} has been added.` |
| Remove one option or dropdown value in the editor | `Launch option removed` | `{name} has been removed.` |
| Remove multiple options in the editor | `Launch options removed` | `{count} launch options have been removed.` |
| Add a merge | `Environment variable merge added` | `{name} has been added.` |
| Remove a merge | `Environment variable merge removed` | `{name} has been removed.` |

If a name is missing or blank, use `The launch option`, `The dropdown value`
or `The environment variable merge` in its place.

### Advanced and recovery

- When the user turns off the per-app **Disable** switch in **Advanced**,
  apply the missing launcher once after the preference saves if automatic
  management is on for that scope. Require a verified, writable, unmanaged
  target. Recheck the account, scope, field and opt-out before writing.
  While automatic Apply is pending, disable one-time **Apply** and leave
  the switch usable so the user can opt out again. Desktop handles the
  change through its normal edit path. Windows shortcuts
  keep direct arguments. An empty Steam field must preserve a saved Original
  on re-enable, retry and later visits.
- Offer one-time **Apply** for a verified, writable, unmanaged app or
  shortcut even with automatic management on. Leave the preference unchanged.
  When the **Inactive** warning appears, offer **Apply DLO command** there
  with the same safeguards and behavior as **Advanced → Apply**.
  Reject stale writes. Disable automatic management before **Revert**
  (restore the saved original) or command **Reset** (clear an exact managed
  command when the original is empty).
- Base **Inactive** on a verified, writable, unmanaged command. With automatic
  management on, show `The DLO command is missing from this app's launch options.`
  for launcher-based apps eligible for Apply, even with no saved profile.
  Wait for pending automatic writes to settle. Windows shortcuts apply
  arguments directly and skip this automatic-on warning. With management
  off for the scope or this app, keep
  `{scope label} is off and the DLO command is not present in the app's launch options.`
  using the host's switch label. Hide the warning for managed, ambiguous,
  loading and read-only fields. A confirmed Apply removes it. If a writable
  Windows game's required live read fails, show
  `Could not reload launch options. {reason}` and **Reload**. Never offer
  Apply based on a cached value.
- On a live Decky upgrade from 1.18 or 1.19, wait for the old unload before
  startup recovery or Apply. Reject a failed or stalled handoff after 15 seconds
  and release subsequent requests. The old window-local record contains only
  Original and the previous launcher command. Assume one user only when already
  signed in at takeover, without an observed account change. Never carry this
  assumption through sign-in, a new window or another reload.
  Restore supported manual installations silently, even when opted out.
  Keep opt-outs unchanged and apply the bare launcher only under ordinary
  automatic management rules. Preserve exact literal flags, including quoted
  values, and simple `mangohud`, `gamemoderun` and `gamescope --` prefixes.
  Reject shell chains and malformed records. Require a ready launcher,
  matching Steam UI and fresh backend identity, a confirmed matching profile,
  stable app type and a live field equal to the saved Original. For shortcuts,
  the account’s VDF must contain that Original or the exact previous launcher
  command if Steam has not flushed the edit. Keep watching for edits while
  rechecking these conditions before the setter. Steam and the backend cannot
  be checked atomically. An edit during the final checks can go undetected if
  Steam withholds both live updates. Never replace an unverified custom command
  automatically. A fresh explicit **Apply** still installs the standard
  launcher with its normal safeguards.
- **Original launch options backups** supports Show, Restore, Copy to
  clipboard, Delete and Delete all. Reserve the empty state for genuinely
  empty history. Show **Failed to load backups** with details and **Reload**
  inside the dialog, without stale rows. Confirm deletions and report
  **Delete failed** for one or **Failed to delete backups** for all. Preserve
  recoverable history and report partial failures. If a required backup
  fails during manual or automatic Apply, preserve Original and the app
  command, report **Failed to apply DLO command** and allow retry.
- After **Delete all** succeeds, show **Deleted original launch options backups**
  with `All original launch options backups for {game} have been deleted.`
  Use the app's display name. If unavailable, use
  `All original launch options backups for this app have been deleted.`
- Always confirm **Reset launch options selection** from **Advanced** and
  **Presets → Preset actions** wherever present. Ask “Do you want to reset
  the launch options selection for this app?” Focus **Cancel** first.
  Only **Reset** clears this app’s selections. Keep definitions, other apps,
  Original and history intact. Back, Escape and dismissal cancel. A failed
  save reports **Failed to save launch options** and preserves prior selections.

### Recipe store and Presets

Keep **Recipe store** separate from the **Steam** library filter. Open the
first saved catalog by default, falling back to **Stores**.
**Preset actions → Open recipe store** opens **Stores** directly. Preserve
store order, metadata updates, removal and default-store recovery, catalog
search and refetch. Review recipes before import, including global effects,
commands and merges. **Add all without review** still requires confirmation.
Opening or canceling a review imports nothing.

Recipes may declare a top-level `environments` array. Desktop requires
its OS ID (`windows` or `linux`). Decky requires **both** `decky` and the
OS ID. For example, the Decky updater declares `["linux", "decky"]`,
so Linux desktop can configure it and Decky on Linux can import it.
Neither Windows host offers it. A list containing only `decky` matches
no host.

Browser previews use the server's platform even without a Steam account.
Decky uses Steam's OS type and falls back to the Steam browser's platform
if the call is unavailable, fails or times out. Never infer the OS from
the device model. If the OS is unknown, show only untagged recipes.

An omitted list allows every host. An empty list allows none. Match IDs
exactly and ignore unknown IDs. Each ID must consist of lowercase ASCII
letters or digits in one or more segments separated by single hyphens.
Skip only the affected recipe for a malformed ID or a non-array value.
Filter before browsing, search, review and either import action. Treat
unsupported missing recipes as unavailable in Presets. Ignore unsupported
`dlo-add-recipe` events. Keep raw `dlo-add-launch-options` arrays, previously
imported options, merge rules and local profiles intact.

Show Game presets before Global presets for each store. Put the author
under the preset dialog title and retain the verification indicator. Keep
missing-recipe import separate from applying a preset. Newly imported preset
values require explicit selection. Respect global choices, show missing or
skipped items, block conflicts and let **Apply preset anyway** apply only
eligible choices. Preserve unrelated selections.

#### Import and preset feedback

After a confirmed, warning-free save, show one success toast with no actions
if the dialog is still active. Desktop clears the previous inline
notice. Decky uses its native toast. This checkout’s Decky plugin has no
Presets page. The audited `origin/with-store` at `d7a7e5f` matches the preset
apply message but omits the required missing-recipe success toast.

| Trigger | Title | Body |
| --- | --- | --- |
| Desktop Recipe store, **Add {name} recipe** in Presets or Decky `dlo-add-recipe`, even for options or merges alone | `Recipe imported` | `{name} recipe has been imported.` |
| Decky `dlo-add-launch-options` with one option | `Launch option imported` | `{name} has been imported.` |
| The same event with multiple options | `Launch options imported` | `{count} launch options have been imported.` |
| **Apply preset** or **Apply preset anyway** | `Applied {name} preset` | `1 launch option applied` or `{count} launch options applied` for zero or more than one |

Use the recipe name for a recipe import, even when adding a missing recipe
from a preset. For a missing or blank name, use `The recipe has been imported.`
or `The launch option has been imported.` as appropriate.

Both **Add to Launch Options** and **Add all without review → Add all**
submit an import. Close only the recipe review on success. Keep the preset
open until separately applied or closed. On successful apply, close the
preset and use its name and eligible selection count, excluding missing
and globally protected choices.

Opening, canceling or dismissing a dialog never triggers success. Block
resubmission during a save. On import timeout show **Recipe save still pending**
with “You can dismiss this review. The save may still finish.” A late save
can still succeed in an open review. A committed import with a warning
closes the review and reports **Recipe import warning** with details.
Keep failed imports open for retry. Show **Recipe import failed** with
details for ordinary imports and the inline error for missing recipes.
If applying a preset fails, keep the error in the dialog for retry.

#### Offline checks

The same synthetic stores and network failures exercised desktop and the
audited `d7a7e5f` query workflows. The following limits apply to both.

| Scenario          | Observed behavior                                                                                                                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cold start        | A failed catalog request shows the host error. **Refetch recipes** retries. Without definitions, a failed preset lookup and a successful empty result both show **No presets found for this app.**                              |
| Restart           | Saved store order and game and global definitions survive restart in each host. Recipe catalogs and transient errors do not. Global definitions bind to the current app.                                                        |
| Refresh           | **Refresh presets** retries both scopes. A failed refresh keeps cached definitions. Failed files retain their previous definitions alongside successful downloads. A store with no definitions drops out, including its errors. |
| Disconnected      | Local restoration works while network queries are paused. A cold request can stay pending until reconnect. A 404 for a preset directory is an empty result.                                                                     |
| Multiple stores   | Metadata update failure preserves the store and position. Retry can replace its metadata. Preset caches separate store URL, repository, branch and scope.                                                                       |
| Review and import | Browsing and missing-recipe review share the full in-memory catalog by URL for one minute, independent of search. Without a catalog the preset lists unavailable IDs. Review and cancellation import nothing.                   |

These are per-host caches, separate from shared launcher files. Preset
definitions become stale after five minutes without expiring from storage.
Desktop browser previews keep store data in the current tab across reloads.

## Accepted differences

- **Library and navigation.** Decky uses Steam’s library, app menu, Quick
  Access, controller navigation and [third-party plugin APIs](../README.md#integration-with-third-party-plugins). Desktop has its
  own grid/list, store filters, search, **Run**, **Open app folder** and
  keyboard controls. In grid and list views, center the Steam app logo over
  the hero when both images load. Keep the logo out of the grid footer
  reflection and skip it for shortcuts. Show the store icon and name
  beside the last played date or **Never played**. Show the same store
  beside **App ID** in details. For non-Steam shortcuts, show **Shortcut**
  without a store icon in both places. Refresh the grid or list on entry,
  window focus and visibility restoration. Keep loaded cards interactive
  during automatic and manual refreshes, preserving search, view, scroll
  and focus. After **Run** hands off to Steam, refresh on the library page
  and allow one delayed recheck if Steam's **Last played** is unchanged.
  Keep the platform tab orders. The
  audited plugin puts Advanced and Presets before Local, Global and groups.
  Desktop lists **Active**, **Local**, **Global**, all named groups, then
  **Hidden** in the scrollable group list. Keep **Presets** and **Advanced**
  separately below it. **Search groups** filters the list including **Hidden**.
  The built-in **Hidden** row counts hidden controls once per switch or
  dropdown and has no group actions. A named group called Hidden keeps its
  own selections, active count and actions.
- **Desktop scrolling.** Scroll the document in both library views and on
  every app details tab. Keep the sidebar visible and **Settings** pinned.
  Keep **All apps** or the current store heading, count, **Refresh library**,
  search, sort and view controls together at the top. Opening an app starts
  at the top. **Back to apps** restores the library position and focus.
  Refreshing a loaded library preserves both.

  Keep the artwork and dot pattern fixed to the viewport. Give the sticky
  header 8px of padding on all sides and a transparent background at the
  top of the page. Fade the 24px backdrop blur, theme tint and dots in
  together over 300ms when scrolling down and out when returning to the
  top. Skip the transition when reduced motion is enabled.

  Keep the app name and **Back to apps** visible while scrolling details.
  Pin **Search launch options and presets** with **Add launch option**,
  **Search launch options** alone on Hidden, or **Search presets** with
  **Refresh presets** and **Preset actions**.
  Switching tabs or editing a search shows the first result. Keep the last
  result and keyboard focus clear of **Current launch command**. Anchor it
  below the options or beside them in wide windows. Long command output,
  dialogs and navigation that exceeds the window height scroll independently.
  Reveal the existing error banner when a launch or details action fails.
- **Desktop search.** Keep group search separate. On Active, Local, Global
  and named groups, **Search launch options and presets** matches option
  names and display names across groups, the **Original launch options**
  label and preset names for this app. For a nonblank query show matching
  visible options first, then **Game presets** before **Global presets**
  within each saved store. Show matching hidden controls under **Hidden**
  after all stores' preset results. Omit empty sections. Unfiltered option
  tabs exclude hidden controls.

  Use Chakra `md` semibold for **Local**, **Global**, **Hidden** and recipe
  store names wherever they appear as section titles in app details, with
  or without a search. Keep the smaller preset labels within each store.

  On Hidden, **Search launch options** matches only hidden controls across
  groups. In both searches show each hidden control once with its group
  above the name when present. Offer only **Unhide** and, where applicable,
  **Unhide with children**. Include descendants outside the results. After
  recovery keep the query and refresh results. Restored matches move into
  the visible sections in combined search. Hidden controls never contribute
  to active counts or commands.

  **Search presets** on Presets matches only preset names. All three details
  searches ignore surrounding whitespace and case. Ctrl+F or Meta+F focuses
  the main field outside dialogs. Selecting a sidebar tab, including the
  current tab, clears both the page search and **Search groups** and shows
  the full contents of that tab. Switching apps also clears both searches.
  Opening a group's actions leaves both searches intact.
  **Use** opens the same preset review from either preset search. Import
  and apply remain separate actions.

  Show **Clear search** for every nonempty search field, including
  **Search apps by name or ID**, **Search groups** and **Search recipes**.
  Clicking it or pressing Enter or Space on the button clears only that
  field, returns focus to it and restores the current view's results.
  Show the shortcut hint only on empty fields that support it.

  | Trigger | Message | Action |
  | --- | --- | --- |
  | Waiting for preset results without a preset match | `Loading presets` (spinner label) | Keep visible and hidden matches available. |
  | No visible option, hidden control or preset matches in combined search | `No matching launch options or presets.` | Change or clear the search. |
  | Hidden controls exist but none matches on Hidden | `No matching hidden launch options.` | Change or clear the search. |
  | No controls are hidden, even if a query remains after recovery | `No hidden launch options.` | Hide an option from its action menu to list it here. |
  | Presets exist but the Presets filter excludes all of them | `No matching presets.` | Change or clear the search. |
  | Presets has no definitions for this app | `No presets found for this app.` | Retry with **Refresh presets**. |
  | **Search recipes** in Recipe store excludes all recipes | `No matching recipes.` | Change or clear the recipe search. |

- **Desktop tools.** Keep Active and the **Current launch command** preview.
  When expanded, use
  [Python composition](../run.py) if automatic management is on for this
  app or its field already contains the managed launcher. Otherwise show
  the current manual field. Windows shortcuts always preview the direct
  **Apply** result. Both manual and direct previews bypass Python.

  Send `preview_command` the app ID, option definitions, merge rules and
  only that app's draft profile, if present. The [isolated interpreter](../apps/desktop/src-tauri/src/preview.rs)
  shows the intended command without checking the filesystem for wrappers.
  Keep `%command%` for Steam's command unless an override replaces it.
  Never execute the draft, reread Steam or save settings for a preview.

  Keep the **Pretty** / **Inline** selector visible and remember the choice
  locally. Default to **Pretty**. Size the panel to its contents and scroll
  long output inside it. While an edit or retry is pending, keep the last
  measured height of the expanded preview. Start compact on first expansion.
  Show a small spinner without visible text as soon as a preview is pending,
  including during the edit debounce. Show the result as soon as it is ready.
  Synchronous previews skip the spinner.
  Show **Failed to load launch command** with **Retry** on failure. Retry only
  the current preview. Hide stale output and copy in both states. Ignore
  late results after edits, app changes or collapse. **Inline → Copy to
  clipboard** copies the entire preview regardless of selection.

  For an empty or whitespace-only preview, follow the
  Windows shortcut exception below where applicable. Otherwise **Pretty**
  shows one **Default** row with `%command%`. **Inline** displays `%command%` and
  **Copy to clipboard** copies that value. This fallback affects presentation
  only. Leave the raw command, Original and Steam field unchanged. Report
  **Copied to clipboard** on success. On failure select the text and show
  **Copy failed. Use Ctrl+C.**
  Preserve Active in the current plugin too. Desktop
  Settings places **Theme** immediately after **Show redistributables**
  and before developer options. On runner hosts, desktop places **Copy DLO
  command** first in Settings, above **Home tab**. Keep Decky’s
  existing placement.
- **Desktop window and startup.** Immediately after **Theme**, show
  **Start minimized**, **Close to tray** and **Start at login**, in that
  order. Default all three on in supported installations. Save each
  independently in desktop preferences, outside the library, Steam account
  and Decky preferences. If `startMinimized` is missing, default it to
  `true` even if the old `showTrayIcon` was `false`. Preserve the saved
  close and login choices.

  Always create the tray icon when supported. Save **Start minimized**
  immediately and apply it only on the next fresh start.
  For manual, installer and login launches with **Start minimized** on,
  keep the window hidden with no taskbar or dock entry and no focus. With
  it off, open the window normally. Restore the saved bounds and maximized
  state whenever the window opens.

  If the tray is unavailable, show
  `The system tray is unavailable. Closing the window will quit Launch Options.`
  under **Start minimized**. Keep the switch editable. When enabled,
  start minimized in the taskbar or dock without taking focus.
  Disable **Close to tray** without changing its saved value and quit on
  close. With a usable tray, closing hides the window if **Close to tray**
  is on and quits otherwise.

  Keep one instance per session across installed and development builds.
  A repeated login launch leaves the existing window alone. A second
  ordinary launch, tray activation or **Open Launch Options** restores
  the same window and requests focus, subject to compositor policy.
  **Quit** exits even with **Close to tray** on. Flush pending edits before
  either close or quit and keep the window accessible on failure.
  **Start at login** controls login registration only. Development runs
  disable registration. Browser preview simulates these preferences in
  the current tab without OS changes.
  If Windows disables the registered startup entry, keep **Start at login**
  off and unavailable. Show `To start at login, turn on Launch Options in Windows Startup Apps.`
  Use the same message if Windows disables it while saving.
- **Desktop updates.** Only eligible signed AppImage and NSIS installations
  show **Check for updates automatically** after **Start at login**. It
  defaults on. **Check for updates** also works after opt-out. Only
  **Install and restart** installs the offered version, after edits flush.
  Keep the app open on failure and let the user retry. A packaged launcher
  setup warning on Linux or Windows x64 leaves the library and Settings accessible.
- **Windows shortcuts.** On native Windows x64, only non-Steam shortcuts
  keep direct writes of the composed command. In the
  [Windows recorder test](windows-shortcut-validation.md#windows-shortcut-launches-through-steam),
  Steam consumed a leading `%command%` and appended the executable path
  as an extra argument. Other positions and live editing remain unverified.
  Remove every standalone `%command%` or `"%command%"` from the composed
  preview, **Apply** and automatic writes, including in browser simulation.
  Preserve embedded text, explicit executable overrides and the exact
  Original for backups and **Revert**. When no arguments remain, **Pretty**
  shows only **Default**, **Inline** is empty and **Copy to clipboard** is
  disabled. Keep the same account settings, backups and recovery as for
  [Windows games](#windows-x64).
- **Integration and timing.** Decky may automatically apply on a Steam app
  page or context menu. Desktop uses the [actions below](#desktop-automatic-apply).
  Keep developer tools in the Decky panel and desktop Settings. The
  **README.md** action and **Debug launch options** sample import remain
  Decky-only by decision.

### Desktop automatic Apply

Check for a missing launcher when the user opens an app's details, chooses
**Reload** in details, presses **Run** in the grid, list or details, or
changes the app's launch options. Apply only to a verified, writable,
unmanaged target. Require automatic management for the current account
and scope and respect per-app opt-outs. No prior profile is required.
This covers Steam games on Linux and Windows x64 and opted-in Linux
shortcuts. Windows shortcuts keep direct arguments. Opening or running
one never installs the DLO launcher.

Use the same safeguards as **Advanced → Apply**. Verify the current Steam
field, preserve Original and save required backups before writing. Recheck
the account, target, settings and prior field so stale work cannot replace
newer edits. Leave managed commands, including supported wrappers, and
ambiguous commands alone. Wait for automatic work to settle before showing
**Inactive**. A successful automatic Apply needs no toast.

**Run** waits for pending edits and any required Apply before handing off to
Steam. A failed save or required Apply stops that launch. Skipping automatic
Apply alone does not block an otherwise valid launch. If automatic Apply
fails in details, report
`Failed to apply DLO command. {reason}` and offer **Apply DLO command**
under **Inactive** if the field is still verified and unmanaged. A failed
Apply from the grid or list reports
`Could not run {name}. Failed to apply DLO command. {reason}`.

Installation, desktop startup, window focus, library scans and refreshes,
search, previews and opening Settings, the catalog or other pages never
trigger a Steam write. Launching a game outside the desktop app does not
trigger desktop automatic Apply.

### Accepted wording

| Context             | Decky                                                                   | Desktop                                              |
| ------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------- |
| Navigation          | Open recipe store · Manage launch options · Manage env. variable merges | Recipe store · Launch options · Env. variable merges |
| Steam apps          | Auto-manage Steam App Launch Options                                    | Auto-manage launch options                           |
| Per-app switch      | Disable "Auto-manage Launch Options" for this app                       | Disable "Auto-manage launch options" for this app    |
| Override hint       | Replace Steam's command for this app (`with-store`)                     | Replace the default command for this app             |
| Name example        | E.g.: Steam Deck Mode                                                   | E.g.: Debug logging                                  |
| On command example  | `E.g.: SteamDeck=1 ~/script/install %command% -novid`                   | `E.g.: LOG_LEVEL=debug %command%`                    |
| Off command example | `E.g.: SteamDeck=0 ~/script/uninstall %command% -novid`                 | `E.g.: LOG_LEVEL=info %command%`                     |
| Preference error    | Unable to save plugin preferences                                       | Unable to save preferences.                          |

On a preference save failure, Decky shows a critical toast with the title
above and the body `Your plugin preferences could not be saved.` Desktop
keeps its inline error.

The plugin in this tree also uses the desktop override hint. The desktop
examples are from the global manager. Keep desktop copy store-neutral where
applicable. For a failed catalog request, Decky can surface a host error
such as “No internet connection” while desktop can report “Could not
download Store data. Check the URL and network connection.” Match new
equivalent text by default.

## Host capabilities and verification

Keep **Current launch command** as the composed preview for managed games.
**Copy DLO command** copies the host's launcher. Keep **Open run log** and
**Browse recipe logs** under **Developer options**. On Linux, preserve
[Decky's shared settings and history](shared-linux-runners.md) and the
literal launcher `~/.dlo/run %command%`.

### Account storage

Version 2 uses the same layout on Linux (Decky and desktop) and native
Windows x64. Paths below are relative to `.dlo` in the OS user's home.
Linux clients share files on the same machine. The layout does not sync
files between machines. Use the nonzero decimal 32-bit Steam account ID
from `userdata`, distinct from the 64-bit SteamID and the app ID.

| File | Scope and contents |
| --- | --- |
| `settings.json` | One catalog across stores and accounts. Keep `"_dloVersion": 2`, `launchOptions`, merge rules and other catalog metadata here. Exclude `profiles`. |
| `stores/steam/<account-id>/settings.json` | Only `profiles`, keyed by app ID. Includes selections, Original, overrides and per-app management opt-outs for games and shortcuts. |
| `stores/steam/<account-id>/backups/<app-id>/*.txt` | Original command history for that store, account and app. Keep the `.txt` extension on backup IDs. |

Keep UI preferences local to each host. Its [preference adapter](../packages/launch-options-core/src/account-preferences.ts)
stores the game and shortcut management switches under
`autoManageByAccount["steam.<account-id>"]`. Older scope preferences
provide defaults until that account saves its own. Decky and desktop
can have different switches for the same account.

On Linux and Windows x64, native `get_library` reports `usesRunner: true`
only with an identified account. Pass `{ activeUser }` to `read_runner`
and check the returned account. Use `runner_history` with that same
account for file backups. If `activeUser` is zero, keep games visible
read-only, disable automatic management and skip the runner read.
[Decky](../apps/decky-plugin/src/adapters/decky/account.ts) binds its
session to the signed-in user and checks the backend identity. Refresh
desktop or reload Decky after switching accounts. Reject stale saves
and delayed callbacks from a previous account.

Clients and the [launcher](../run.py) remove the version marker from
the in-memory catalog and add the current account's profiles. A new account starts
with empty profiles and still inherits global defaults. A missing or
ambiguous identity must never select another account's data. If the
launcher cannot resolve a valid version 2 library and account, it passes
through Steam's command. Keep logs and recipe caches outside account folders.

#### Migration and recovery

Upgrade all writers and the shared launcher together before adopting
version 2. Older clients expect profiles in the catalog or still write
the previous account files. Startup, launcher setup, library reads and
history lists do not migrate legacy settings. Preparing a missing launcher
for [desktop automatic Apply](#desktop-automatic-apply) is a managed write.
Its verified profile or backup save can trigger migration before the Steam
field changes. A first edit can upgrade a recognized installed launcher
even when editing only the catalog.

- **Linux.** The first verified settings or catalog save, backup save or
  backup deletion claims the old profiles and entire history for one
  account. See [Linux migration](shared-linux-runners.md#library-migration).
- **Windows.** Until its first compatible settings save, an account with
  `accounts/<account-id>/settings.json` reads that entire legacy library,
  even if another account has migrated. Keep the original file. If its
  catalog conflicts with the shared one, block the save and preserve both.
  The old account's `backups/` can move independently on a history change.
- **Earlier desktop local storage.** Import the account's local library
  on save and retain the local copy. [Combine profiles](../packages/launch-options-core/src/utils/settings.ts)
  only when normalized catalogs match and overlapping profiles and metadata
  agree. Stop on conflicts. Keep local history available alongside file backups.

The [desktop storage layer](../apps/desktop/src-tauri/src/runner/storage.rs)
and [Decky backend](../main.py) serialize writes at the library root.
Compare the combined settings with the reviewed snapshot. Reject unsafe
paths, duplicate JSON keys, unknown versions and competing nonempty
backup trees. Publishing `.settings-pending.json` commits a settings
change. The journal records `store`, `accountId`, `global` and `account`.
Readers use the committed catalog and
only the matching account's pending profiles. The next writer finishes
the recorded account's save even if another user is now active. Write
the account file before the catalog and remove the journal last.

If interrupted, keep the journal and both settings files together.
Resolve permission or file conflicts, refresh and retry with an updated
client. Never delete a journal to force a retry. For rollback, stop all
writers, preserve the current tree separately and restore a complete
matching pre-upgrade backup with compatible clients. A settings file alone
cannot restore moved history, host preferences or Steam launch fields.

### Windows x64

The native desktop app installs the [bundled runtime](windows-python.md)
at packaged startup. Development startup skips installation. Runtime setup
and ordinary reads leave Steam fields alone. Check the runtime on managed
game edits, [automatic Apply](#desktop-automatic-apply) and explicit **Apply**.
An eligible game can switch to the launcher on the first details visit
or **Run**, even with an empty field and no profile. Preserve the saved
Original when converting a previously composed command. Never capture the
launcher as Original or wrap it again. Keep one-time **Apply** independent
of the automatic management preference.

Use the [native launcher](../apps/desktop/src-tauri/src/runner_windows.rs)
as the source of the Steam field. It quotes the system `cmd.exe` and the
launcher path. Explicit `run.cmd` prevents another `run` executable
from taking precedence. For example, a profile with spaces produces

```text
"C:\Windows\System32\cmd.exe" /d /v:off /s /c ""C:\Users\Alex Smith\.dlo\run.cmd" %command%"
```

Use the literal absolute profile path unless it contains `%`. Only then use
`"%USERPROFILE%\.dlo\run.cmd"` so `cmd.exe` expands the path once. Before
provisioning or applying this form, require `USERPROFILE` to match `home`
exactly. A mismatch blocks both operations. Keep the command recognizable
for **Revert** and **Reset**, report `ready: false` and show the profile warning.

> USERPROFILE does not match your Windows profile. Check USERPROFILE and restart Launch Options before applying or copying the DLO command.

- Use `windowsCommand` verbatim. Keep the Windows
  browser preview on its in-memory direct command simulation.
- Pass `expectedSettings` to `save_runner_catalog`, `save_runner_settings`
  and `save_launch_options`. Persist settings and required backups before
  changing the Steam field. Recheck the account, target and prior command
  and reject stale edits. For Windows shortcuts pass `managed: false` to
  `save_runner_settings`, then use `save_launch_options` for any direct
  write with the newly saved settings as the expected value.
- At launch, `.dlo/run.cmd` runs `.dlo/run.py` with `.dlo/python/python.exe -IB`
  and the adjacent `shared.py`. The runner reads Steam's `ActiveUser` from
  `HKCU\Software\Valve\Steam\ActiveProcess` and `SteamAppId` from the process
  environment. If either is unavailable, pass through Steam's command.
  Keep the latest run log in `.dlo/debug.log` under the Windows profile.
- Resolve `~/.dlor/run` inside recipe options to the bundled interpreter
  and `.dlor/run.py`. The standalone `.dlor/run.cmd` uses that same
  interpreter. The [recipe helper](../defaults/dlor-run.py) runs the
  [standalone Python script](windows-python.md#recipe-commands) directly
  with the install directory as its only argument. Start the game separately
  with its original arguments and return its exit status even if the helper fails.

### Live shortcuts and verification

Desktop live shortcut editing on x64 Linux and Windows requires verified
Steam IPC and an existing local `SharedJSContext` owned by the same Steam
client. Never enable debugging automatically. Match the account, shortcut
ID, name, executable, start directory and prior command. Confirm the new
value through Steam. If verification is unavailable, keep the shortcut
read-only until the user fully exits Steam and chooses **Refresh library**.
Never overwrite a live `shortcuts.vdf` or switch a pending live save to a
file edit.

Use isolated fixtures to check success, cancellation, disabled states and
recovery. Report unverified behavior separately. In particular, keep
**Paste from clipboard** in scope even when a host denies clipboard access.
Distinguish [isolated Windows checks](windows-shortcut-validation.md)
from launches through Steam, live editing and controller tests.
