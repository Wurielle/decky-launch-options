<h1 align="center">
   Decky Launch Options
</h1>

<p align="center">
   Manage launch options for your apps with ease 🍃
</p>

![Screenshot of the Decky Launch Options plugin on the Steam Deck](./assets/screenshot.png)

## Features

- [x] Manage all your most used launch options in one place
- [x] Enable or disable launch options per app
- [x] Enable launch options globally for all apps
- [x] Supports different behaviors when a launch option is on or off

## Table of Contents

- [Installation](#installation)
    - [Upgrading an existing library](#upgrading-an-existing-library)
    - [Windows x64 desktop](#windows-x64-desktop)
    - [Decky plugin](#decky-plugin)
- [Recipes](#recipes)
- [How to use](#how-to-use)
    - [Add a new tab](#add-a-new-tab)
    - [Add a dropdown](#add-a-dropdown)
    - [Add an Environment Variable Merge](#add-an-environment-variable-merge)
    - [Change execution priority](#change-execution-priority)
    - [Advanced scripts](#advanced-scripts)
        - [Wrapper script with `--`](#wrapper-script-with---)
        - [Setup script with `&&`](#setup-script-with-)
        - [Inline wrapper script with `--`](#inline-wrapper-script-with---)
        - [Inline setup script with `&&`](#inline-setup-script-with-)
- [Integration with Third-Party plugins](#integration-with-third-party-plugins)
- [Understanding launch options](#understanding-launch-options)
- [Philosophy](#philosophy)
- [Development](#development)

## Installation

The [desktop app](#desktop-development) works without Decky Loader or the plugin.
On Linux, both apps use the same [shared launchers](docs/shared-linux-runners.md).

For regular releases, the plugin and desktop app share the same version.
Open [Releases](https://github.com/Wurielle/decky-launch-options/releases)
and choose **Assets** under the version you want. Download `decky-launch-options.zip`
for Decky or a [desktop installer](docs/desktop-distribution.md#choose-an-installer)
for Windows x64 or Linux x86-64. The desktop packages are unsigned and require
manual upgrades. The `v1.9.x` compatibility releases only include the plugin.

By default, the desktop app starts in the system tray, including when an
installer starts it for you. Choose **Open Launch Options** from the tray
or launch the app again to open the window. If the tray is unavailable,
use the taskbar or dock. You can change [how the app starts](#desktop-development)
in Settings.

### Upgrading an existing library

**Back up the entire `.dlo` folder in your home directory or Windows
profile before upgrading.** On Linux, update Decky Launch Options and
the desktop app together if you use both. Older versions can overwrite
the new layout. Stop older clients before making changes.

Each OS user now has one catalog of launch options, global defaults and
environment variable merges. Editing it can affect every Steam account
on that profile. Each account keeps its own selections, original commands,
overrides and backup history for games and shortcuts. Check automatic
management separately in Decky and desktop for each Steam account.

- **Linux and Decky.** Sign in to the account that should inherit the old
  profiles and history before the first save. On desktop, opening app
  details or choosing **Run** can trigger that save if automatic management
  needs to install a missing launcher. Catalog edits, backup saves and
  backup deletions also count. Other accounts start with the shared
  definitions and their own empty profiles.
  - **Upgrading Decky from 1.18 or 1.19 in the same Steam window.**
    Stay signed in to the same Steam account while updating. The old plugin
    did not record an owner, so recovery assumes one user for this upgrade.
    Decky silently restores supported custom launcher commands, including
    their flags, even for manually managed apps. The standard launcher still
    follows your automatic management settings. Decky leaves the field alone
    if it cannot verify the account, saved Original or current Steam field.
    Keep a separate copy of custom commands before restarting Steam. The
    old handoff exists only in that window.
- **Windows x64.** Each older account keeps using its own library until
  migrated. If its definitions differ from the shared catalog, saving
  stops. Preserve both copies and reconcile the differences before retrying.

Starting the app, reading settings or listing backups does not migrate
the library. Decky can still apply options automatically from an app page
or menu. See [account storage and recovery](docs/decky-desktop-parity.md#account-storage)
for file locations and interrupted upgrades.

### Windows x64 desktop

You can also [build locally](#test-and-build) or [download a Windows test installer](#download-desktop-test-builds).
The [Windows shortcut test](docs/windows-shortcut-validation.md#windows-shortcut-launches-through-steam)
checked arguments at launch after offline configuration. Live shortcut editing
was unavailable. The full managed game launcher still needs
[verification through Steam](docs/windows-shortcut-validation.md#managed-windows-games).

Run `launch-options-setup-<version>-windows-x64.exe`
for a current-user installation or use `launch-options-setup-<version>-windows-x64.msi`
for managed deployment. [Signed releases](docs/desktop-distribution.md#choose-an-installer)
use shorter filenames. The app uses
WebView2 and sets up its [bundled Python and launchers](docs/windows-python.md)
in your Windows profile at startup. Launcher setup and local launch options
work offline. You don't need to install Python, PowerShell, Bash or another shell.

By default, opening a Steam game's details, choosing **Run** or changing
an option can add the Windows launcher to the game's launch options.
The desktop app keeps your original options. To manage games manually,
turn off **Settings → Auto-manage launch options** before opening game
details. Use **Advanced → Apply** for a one-time change. The launcher
reads your selections each time you play, even with the desktop app closed.

- **Current launch command** previews the combined options. **Settings →
  Copy DLO command** copies the launcher for your PC. Leave `%command%`
  intact. Only profile paths containing `%` use `%USERPROFILE%` in the
  launcher. If you see a profile mismatch warning, check `USERPROFILE`
  and restart Launch Options before applying or copying the DLO command.
  Use **Apply** to have the app handle backups.
- **Non-Steam shortcuts** use the combined command directly. Automatic
  management is off by default. Enter arguments such as `-log` without a
  leading `%command%`. In the Windows test, Steam passed the app its own
  executable path as an extra argument when that marker came first.
  Launch Options removes standalone `%command%` markers from the shortcut
  preview and applied command. **Revert** restores the exact original.
  Keep the game launcher out of shortcut launch options.
- In **Settings → Developer options**, use **Open run log** for the most
  recent launcher run or **Browse recipe logs** for individual helper runs.
  Review arguments and environment values before sharing a log.

### Decky plugin

> [!IMPORTANT]
> Decky Plugin Store updates have been [halted until further notice](https://github.com/Wurielle/decky-launch-options/issues/111), please download the plugin from the [releases page](https://github.com/Wurielle/decky-launch-options/releases/latest).

* [Download](https://github.com/Wurielle/decky-launch-options/releases/latest) `decky-launch-options.zip` and import it
  in Decky Loader
* Or copy the link to `decky-launch-options.zip` and import it in Decky Loader

> **Note:** You might need to enable `Developer mode` in the Decky Loader settings


## Recipes

Decky Launch Options does not come with a pre-defined set of launch options [by design](https://github.com/Wurielle/decky-launch-options/issues/48).

If you wish to import a pre-defined set of
launch options to quickstart your use of this plugin or create your own
collection that you can share with others, I recommend checking out
the [Decky Launch Options Recipes](https://github.com/Wurielle/decky-launch-options-recipes)
plugin or downloading the version with the recipe store on the [releases page](https://github.com/Wurielle/decky-launch-options/releases/latest).

On Windows x64, a managed Steam game's recipe option can use
`~/.dlor/run <recipe> <script> [commit] -- %command%`. The launcher resolves
this shorthand inside the option. Keep it out of Steam's launcher field.
Supply the script name without an extension. Windows uses
[bundled Python](docs/windows-python.md#recipe-commands) to run
`recipes/<recipe>/scripts/<script>.py` with the game installation directory
as its only argument. Choose a revision that provides the standalone Python
file and supports Windows. The Bash examples below apply to Linux and SteamOS.

Only use trusted recipes. A full 40-digit lowercase hexadecimal commit hash lets the helper reuse
a verified cached download offline after the first successful fetch.
Omitting the commit requests the `dev` branch on each launch.
If the helper fails, the launcher continues with the game.

## App presets

Each app's **Launch Options → Presets** tab discovers presets from every configured
recipe store, including recipes you have not imported. Open a preset to review its
launch options and exact dropdown choices, then confirm the selections for that app.
Unrelated options, other apps, and global selections are preserved. Importing or
applying a preset does not run its commands; normal app launching remains responsible
for execution.

Globally enabled controls are the highest user preference. Presets do not change
those definitions, create per-app overrides for them, or erase existing manual app
overrides. A conflicting dropdown choice is reported as **protected by global
preference**, not as a missing recipe. Matching inherited globals already satisfy
the preset; protected conflicts remain unchecked unless the requested values are
already effectively selected. This protection also applies during preset recipe
recovery imports and re-imports; ordinary manual settings behavior is unchanged.

Missing references offer **Review import** or **Review re-import** through the existing
recipe import dialog. Review and accept each recipe before it is saved. Cancelling an
import leaves the preset dialog open: **Apply available options** selects only the
available subset and explicitly lists skipped references. The green check appears only
when **all** referenced options are effectively selected, including inherited globals
and manually selected choices. The plugin checks your current selections each time.
Presets reuse installed options by stable launch-option ID across recipe stores,
including older imports without store metadata. A matching name alone is insufficient.

Store authors can publish one JSON file per preset at
`presets/steam/<app-id>/<preset-id>.json`:

```json
{
  "id": "handheld",
  "name": "Handheld",
  "author": "ExampleAuthor",
  "description": "Enable the renderer's low quality choice.",
  "notes": ["Enable the renderer in the game's settings."],
  "launchOptions": [
    { "recipeId": "renderer", "launchOptionId": "renderer-quality-low" }
  ]
}
```

The ID must match the filename. References use stable recipe IDs and individual
launch-option IDs. Each dropdown value has its own ID, separate from the shared
`valueId`. Presets contain references only. If an option is missing, the plugin
looks up the referenced recipe in the preset store's repository and branch and
offers it for review before import. Duplicate references, ambiguous IDs, malformed
files, and conflicting dropdown choices are rejected.

`author` is required and contains a GitHub username without an `@` prefix or profile
URL. It appears in the list and review dialog. Optional `notes` are an array of plain
strings displayed after the description in the dialog.

Presets in the literal `presets/steam/*/` directory are available to every Steam app
alongside its app-specific presets. Choosing one applies its selections only to the
current app. Matching preset IDs in the two directories remain separate entries.

Discovery uses GitHub's Contents API, caches by store configuration and app ID for five
minutes, and limits preset/catalog requests to four in flight. **Refresh presets**
bypasses the cache. A missing app directory counts as an empty result. The list
shows each store and its discovery errors only when that store has at least one
visible preset. Cached presets remain available after a failed refresh. If
discovery fails and no presets are available, the list shows “No presets found
for this app.” No GitHub login or bundled token is required.
GitHub's unauthenticated rate limit is shared by IP, so rate-limit errors may require
waiting before retrying. Preset export, sharing, and submission are not included.

## How to use

### 1. Create a launch option

Open the plugin tab to manage your launch options and create a new launch option.

![Screenshot of the launch options settings for the plugin](./assets/manage-launch-options.png)

* **Name** — A label to identify the launch option (e.g. "MangoHud", "Steam Deck mode")
* **Enable globally** — When enabled, this marks the launch option as opt-out: the on command will run automatically for all apps by default until disabled
* **On command** — The command that runs when the toggle is **switched on**, the launch option is enabled globally or the launch option is selected in a dropdown
* **Off command** — The command that runs when the toggle is **switched off**

> **Example:** For a "Steam Deck mode" launch option, you could set:
> * **On command:** `SteamDeck=1 %command%` — enables Steam Deck compatibility
> * **Off command:** `SteamDeck=0 %command%` — disables Steam Deck compatibility
>
> If you only need to run a command when enabled (e.g. MangoHud), you can leave the **Off command** empty or vice
> versa:
> * **On command:** `mangohud %command%`
> * **Off command:** *(empty)*

### 2. Toggle launch options per app

On your app page, click on the settings button and click on **Launch Options**.

Launch Options opens on **Local** by default. To start on **Active**, change
**Home tab** above **Sort launch options** in the plugin panel. The change
takes effect the next time you open an app's launch options. Switching tabs
while editing leaves your home tab unchanged.

![Screenshot of the settings for an app in Steam](./assets/app-page.png)

![Screenshot of the Decky Launch Options plugin on the Steam Deck](./assets/screenshot.png)

You can enable or disable launch options to your liking.
Each launch option is a **switch**. When you turn it on for an app, the **On command** is used.
When you turn it off, the **Off command** is used instead.

* **Locally enabled** launch options are opt-in — they are off by default and you can enable them if you need them
* **Globally enabled** launch options are opt-out — they are on by default and you can disable them if you don't need
  them
* If you already had launch options before, they will be placed in the "Original launch options" field and will be
  executed normally. It is recommended to remove the original launch options once you have configured all your launch
  options with the plugin.

### Hide launch options

Choose **Hide** from a launch option's menu to hide that control across apps and accounts
using this catalog. **Hide with children** also hides its descendants, even when hierarchy
display is off. A dropdown includes all values with the same Value ID, including future imports.
Hidden controls contribute neither On nor Off commands. Their saved selections stay intact.

Open **Hidden** at the end of the tabs and choose **Unhide** on each control you want to restore.
Restoring a parent leaves its hidden children alone. Reimporting a recipe keeps your choices.

### Add a new tab

- Use the same `Group` name for every launch option that should appear in the same tab

![Example of a custom tab created from the `group` field](./assets/new-tab.jpg)

### Add a dropdown

Launch options can also appear in a dropdown. This is preferable when multiple launch options target a singular change.

<table>
  <tr>
    <td align="center"><strong>Before</strong></td>
    <td align="center"><strong>After</strong></td>
  </tr>
  <tr>
    <td><img src="./assets/dropdown-before.jpg" alt="Before using valueId and valueName, multiple launch options appear separately" /></td>
    <td><img src="./assets/dropdown-after.jpg" alt="After using valueId and valueName, launch options appear in a single dropdown" /></td>
  </tr>
</table>

For each launch option that should appear in a dropdown:

- Use the same `Value ID`
- Use the same `Name`
- Use a unique `Value Name` shown in the dropdown
- Set `Fallback Value` to `On` on a launch option to use it as the default value

![Fields used to configure a dropdown launch option](./assets/dropdown-value-id.jpg)

### Add an Environment Variable Merge

Some environment variables accept multiple joined values. If several launch options set the same variable, you can configure
a merge so their values are joined instead of one overriding another.

Click on **Manage env. variable merges** in the plugin tab and add a **New merge**:

![Environment Variable Merges page](./assets/env-variable-merges.jpg)

- **Environment variable name** — The exact variable name, such as `MANGOHUD_CONFIG`.
- **Delimiter** — The separator that variable expects, such as `,` for `MANGOHUD_CONFIG` or `;` for `WINEDLLOVERRIDES`.

For example, with `MANGOHUD_CONFIG` configured to merge using `,`, these two enabled launch options:

```bash
MANGOHUD_CONFIG="cpu_temp" %command%
MANGOHUD_CONFIG="gpu_temp" %command%
```

produce this combined launch option:

```bash
MANGOHUD_CONFIG="cpu_temp,gpu_temp" %command%
```

Only configure merges for environment variables that support multiple values, and use the delimiter expected as documented by the program reading the environment variable.

### Change execution priority

Each launch option has an optional numeric **Priority** field which defaults to `0`.
Higher priority launch options run first: increase it to run a command earlier, or decrease it to run a command closer to `%command%`. 
Negative values are supported as well.

For example, enabling these options:

| On command | Priority |
|------------|----------|
| `gamescope -f -- %command%` | `10` |
| `mangohud %command%` | `-10` |

produces:

```bash
gamescope -f -- mangohud %command%
```

Priority also resolves conflicts between environment variables that are **not configured to be merged**. 
If a launch option sets `SteamDeck=0 %command%` with priority `0` and another sets `SteamDeck=1 %command%` with priority `10`, the highest priority
value overrides all others. In this case it will be `SteamDeck=1 %command%`. 

### Advanced scripts

> **Warning:** Only enter scripts and commands you trust in these fields. They can modify or delete files and make other
> changes to your system. Decky Launch Options supports these capabilities to match what Steam's launch options already
> allow. Use them at your own discretion. I am not responsible for any damage caused by scripts or commands you run.

Decky Launch Options supports wrapper scripts using `--` and setup commands chained with `&&` to allow you to pass arguments directly to your scripts and commands instead of the targeted app.
You can run a local script file, a local command or even a short inline `bash -c` command, feel free to be creative!

* Use a wrapper script with `--` when your script should launch the app
* Use a setup command followed by `&&` when the app should start after the command succeeds

> **Warning:** Always include `%command%` when using a custom script or command in a launch option. It identifies where
> the app belongs and lets the plugin distinguish the script's arguments from the app's arguments.

The script file examples invoke `bash` explicitly, so the files do not need executable permissions.

#### Wrapper script with `--`

Script example `~/scripts/launch-app.sh`:

```bash
#!/usr/bin/env bash
set -e

# Read this script's required profile argument, then the -- separator.
profile="$1"
shift
if [[ "$1" != "--" ]]; then
    printf 'Usage: launch-app.sh PROFILE -- COMMAND [ARG...]\n' >&2
    exit 1
fi
shift

printf 'Launching with profile: %s\n' "$profile" >> ~/app-launch.log
exec "$@"
```

Allows you to run a launch option like:

```bash
bash ~/scripts/launch-app.sh handheld -- %command%
```

The script reads `handheld` and skips `--`, then uses `exec "$@"` to launch the app with the remaining arguments.
Keep the quotes around `"$@"` so arguments containing spaces stay intact.

#### Setup script with `&&`

Script example `~/scripts/prepare-app.sh`:

```bash
#!/usr/bin/env bash
set -e

profile="$1"
printf 'Preparing profile: %s\n' "$profile" >> ~/app-launch.log
```

Allows you to run a launch option like:

```bash
bash ~/scripts/prepare-app.sh handheld && %command%
```

The script runs with `handheld` as its argument. `&&` starts the app only if the script succeeds.
No `exec "$@"` is needed because the app is launched separately.

#### Inline wrapper script with `--`

Inline example:

```bash
bash -c 'printf "Starting app\n"; exec "$@"' -- %command%
```

Here, `--` fills the script-name slot used by `bash -c`, so `"$@"` contains the app command and its arguments.
`exec "$@"` launches the app.

#### Inline setup script with `&&`

Inline example:

```bash
bash -c 'printf "Preparing profile: %s\n" "$1"' -- handheld && %command%
```

Here, `--` fills the script-name slot, and `$1` holds `handheld`. `&&` starts the app only if the script succeeds,
so no `exec "$@"` is needed.

## Integration with Third-Party plugins

If you're a plugin developer and would like to offer an easy one-click button to add your plugin's launch options via
Decky Launch Options, you can do so by dispatching the `dlo-add-launch-options` custom event:

```typescript
window.dispatchEvent(new CustomEvent('dlo-add-launch-options', {
    detail: [
        {
            id: 'portal-args',
            name: 'Portal args',
            on: '-novid +cl_showfps 3',
            off: '',
            enableGlobally: false,
        },
        {
            id: 'mangohud-command',
            name: 'MangoHud command',
            on: 'mangohud %command%',
            off: '',
            enableGlobally: false,
        },
        {
            id: 'steam-deck-env',
            group: 'Steam Utils',
            name: 'Steam Deck env',
            on: 'SteamDeck=1',
            off: 'SteamDeck=0',
            enableGlobally: true,
        },
    ]
}));
```

This will prompt the user to review and confirm the provided launch options.
You can also check if Decky Launch Options is available with:

```typescript
(window as any).hasDeckyLaunchOptions
```

### Import a recipe

Dispatch `dlo-add-recipe` with a recipe object to review and import its launch options and environment variable merges
together. Either list can be omitted: a recipe can contain launch options, merge rules, or both. The existing
`dlo-add-launch-options` event remains available for importing a launch option array.

Recipes in a store or a `dlo-add-recipe` event can include an optional top-level `environments` array.
Desktop requires its operating system (`windows` or `linux`). Decky requires both `decky` and the operating
system it runs on. For example, `["linux", "decky"]` supports Linux desktop and Decky on Linux, while
`["windows", "linux", "decky"]` supports both applications on both systems. An empty array or `["decky"]`
alone supports neither application. Omit the field to keep a recipe available everywhere.

Decky skips explicitly tagged recipes when it cannot identify the operating system. Unknown host IDs are
ignored. Malformed or unsupported recipes are skipped even during preset recovery. Previously imported
options and saved selections are preserved.

```typescript
window.dispatchEvent(new CustomEvent('dlo-add-recipe', {
    detail: {
        name: 'MangoHud',
        environments: ['linux', 'decky'],
        launchOptions: [
            { id: 'mangohud-cpu-temp', name: 'CPU temperature', on: 'MANGOHUD_CONFIG="cpu_temp"' },
            { id: 'mangohud-gpu-temp', name: 'GPU temperature', on: 'MANGOHUD_CONFIG="gpu_temp"' },
        ],
        environmentVariableMerges: [
            { id: 'mangohud-config', name: 'MANGOHUD_CONFIG', delimiter: ',' },
        ],
    },
}));
```

Each merge has an optional stable `id`, a case-sensitive variable `name`, and a literal `delimiter` (including `''` for
direct concatenation). Reimporting a matching ID updates that rule without duplicating it; use the same ID for a shared
variable across recipes. Unrelated rules and per-app selections are preserved. Omitting `environmentVariableMerges` or providing
an empty list leaves existing rules unchanged. Nothing is imported until the user accepts the dialog.

Saved settings also use `environmentVariableMerges`. Older `envVariableMerges` settings are read automatically and use
the full name on the next save. If both properties are present, `environmentVariableMerges` takes precedence, including
an explicitly empty list.

### `LaunchOption` properties:

| Property         | Type      | Description                                                                                                |
|------------------|-----------|------------------------------------------------------------------------------------------------------------|
| `id`             | `string`  | Stable unique identifier used to select values and update the launch option during reimport.               |
| `name`           | `string`  | Display label shown in the UI.                                                                             |
| `on`             | `string`  | Command that is run when the launch option is enabled.                                                  |
| `off`            | `string`  | Command that is run when the launch option is disabled.                                                 |
| `enableGlobally` | `boolean` | Mark the launch option as opt-out: this makes the on command run automatically for all apps.                                                                    |
| `group`          | `string`  | Group name that creates a new tab in the UI.                                                               |
| `valueId`        | `string`  | Shared identifier that groups launch options into a dropdown.                                              |
| `valueName`      | `string`  | Display name shown for the dropdown value in the UI.                                                       |
| `fallbackValue`  | `boolean` | Mark as default value for its `valueId` dropdown.                                                               |
| `priority`       | `number`  | Execution priority for the launch option. Higher values run first; negative values run closer to %command% |

> **Note:** Every property of a launch option is optional but I recommend at least setting a static id for each one to
> allow Decky Launch Options to override launch options with matching ids in case the user decides to import them again.

### Example: add a new tab

```typescript
window.dispatchEvent(new CustomEvent('dlo-add-launch-options', {
    detail: [
        {
            id: 'steam-deck-env',
            group: 'Steam',
            name: 'Steam Deck',
            on: 'SteamDeck=1',
            off: 'SteamDeck=0',
            enableGlobally: true,
        },
        {
            id: 'mangohud',
            group: 'MangoHud',
            name: 'MangoHud',
            on: 'mangohud %command%',
            off: '',
            enableGlobally: false,
        },
    ]
}));
```

### Example: add a dropdown

```typescript
window.dispatchEvent(new CustomEvent('dlo-add-launch-options', {
    detail: [
        {
            id: 'mangohud-config-preset-none',
            group: 'MangoHud',
            name: 'MangoHud Preset',
            on: '',
            enableGlobally: false,
            valueId: 'mangohud-config-preset',
            valueName: 'None',
            fallbackValue: true,
        },
        {
            id: 'mangohud-config-preset-1',
            group: 'MangoHud',
            name: 'MangoHud Preset',
            on: 'MANGOHUD_CONFIG="preset=1"',
            enableGlobally: false,
            valueId: 'mangohud-config-preset',
            valueName: 'FPS Only',
        },
        {
            id: 'mangohud-config-preset-4',
            group: 'MangoHud',
            name: 'MangoHud Preset',
            on: 'MANGOHUD_CONFIG="preset=4"',
            enableGlobally: false,
            valueId: 'mangohud-config-preset',
            valueName: 'Detailed',
        },
    ]
}));
```

### Switch launch options for an app

Once the user has accepted your launch options, your plugin can switch them on or off for one app, the same way the
user does on the app's page. Dispatch `dlo-set-app-launch-options` with the app ID and a map of launch option IDs to
`true` or `false`:

```typescript
window.dispatchEvent(new CustomEvent('dlo-set-app-launch-options', {
    detail: {
        appid: 1091500,
        state: { 'mangohud-command': true, 'mangohud-config-preset-4': true },
        onResult: (result) => console.log(result),
    }
}));
```

Dispatch `dlo-get-app-launch-options` with `appid` and `onResult` to read the active launch options for that app
without changing anything. Both events return only the launch options currently active for that app through `onResult`:

```typescript
type LaunchOption = {
    id: string
    name: string
    on: string
    off: string
    enableGlobally: boolean
    group: string
    valueId: string
    valueName: string
    fallbackValue: boolean
    priority: number
}

type AppLaunchOptionsResult =
    | {
        ok: true
        appid: number
        // true when the app's Steam launch options run through Decky Launch Options
        managed: boolean
        // launch options currently active for this app
        launchOptions: LaunchOption[]
    }
    | { ok: false, error: string, settingsSaved?: false }
    | {
        ok: false
        error: string
        settingsSaved: true
        appid: number
        managed: null
        launchOptions: LaunchOption[]
    }
```

Results reflect saved settings. If Set saves the selection but cannot confirm the Steam command, the result includes
`settingsSaved: true` and `managed: null`. The selection may already affect launches. Read the app again to check
Steam's status before retrying.

To list visible launch options in Decky Launch Options (both active and inactive), dispatch
`dlo-get-launch-options` with `onResult`:

```typescript
window.dispatchEvent(new CustomEvent('dlo-get-launch-options', {
    detail: {
        onResult: (result) => console.log(result),
    }
}));

type LaunchOptionsResult =
    | {
        ok: true
        launchOptions: LaunchOption[]
    }
    | { ok: false, error: string }
```

* Only visible launch options can be switched. If any ID is unknown or hidden, nothing changes and `onResult` receives an
  error. New commands always go through `dlo-add-launch-options` or `dlo-add-recipe`, where the user reviews them.
* Switching a dropdown value on selects it; switching it off disables the whole dropdown for that app. A globally
  enabled launch option outside a dropdown, switched back on, follows the global default again.
* `appid` is a number or a string of digits. Unknown apps are refused before anything is saved.
* After saving, Decky Launch Options puts its command in the app's Steam launch options, as opening the app's page
  does. If the user turned off automatic management for that app or that kind of app, the Steam launch options are left
  alone and `managed` tells you whether the change will take effect.
* Requests for the same app run in dispatch order. Reads for other apps and `dlo-get-launch-options` return
  confirmed settings without waiting for pending edits.
* Decky Launch Options does not track which plugin added which launch option: a plugin switches the IDs it chose
  itself. Prefix them with your plugin's name (e.g. `my-plugin:mangohud`) so they cannot clash with other plugins.
  `dlo-get-launch-options` returns every visible option's `on` and `off` commands, so you can find an equivalent
  option the user created by hand and switch it instead of adding a duplicate.

Check `window.deckyLaunchOptionsApiVersion` (currently `1`) before using these events. Versions without them do not set
it.

## Understanding launch options

> This section is purely educational as this is not really explained by Steam and could help those not familiar with command-line tools.

Launch options are instructions that change how an app starts. They can supply settings, launch the app through another
tool, or pass options directly to the app. The examples below use Steam's launch options on Linux, including SteamOS.
Tools used in the examples must already be installed.

### The `%command%` placeholder

`%command%` stands for the command Steam uses to start the app. This can include a compatibility tool such as Proton,
so it is more than just a placeholder for an executable file's path. Leave `%command%` as written; you do not need to
replace it with the app's location.

This placeholder belongs to Steam's launch options; a terminal does not replace it automatically.

For a typical launch option, the layout is:

```text
[environment variables] [wrapper commands] %command% [app arguments]
```

- **Environment variables** are named settings made available to the launched processes, written as `NAME=value`.
- **Wrapper commands**, also called prefixes, launch the next command in the chain. For example, `mangohud` starts the
  app with an overlay; it does not need to finish before the app starts.
- **App arguments**, also called suffixes, are extra options placed after `%command%`. The app decides what they mean.

Separate setup commands can also go before the launch using `&&`. They must finish successfully before the next command
runs. If a setup command fails, the commands after its `&&` do not run.

> **Note:** Always include `%command%` when adding environment variables, wrappers, or custom setup commands around the
> app's launch. This tells Steam where to insert the app's original launch command.

### Simple examples

#### Environment variables

```bash
MANGOHUD_CONFIG="cpu_temp,gpu_temp" %command%
```

This sets a configuration value for MangoHud. It does not enable MangoHud by itself; the overlay must also be enabled.
The comma joins two settings in the format expected by MangoHud. See its
[configuration documentation](https://github.com/flightlessmango/MangoHud#environment-variables) for supported settings.

Write assignments without spaces around `=`. If a value contains spaces, put quotes around the whole value, such as
`EXAMPLE_SETTING="some text"`. That last name is only an illustration; a variable has an effect only if the app or tool
recognizes it.

#### Wrapper commands

```bash
mangohud %command%
```

This launches the app through MangoHud. A wrapper's own arguments belong before `%command%`, alongside the wrapper.

#### App arguments

```bash
%command% -novid +cl_showfps 3
```

Here, `-novid` and `+cl_showfps 3` are passed to the app. These are app-specific examples, not options that work with every
app. Use the arguments documented by the app you are configuring. Keep an argument and its value together, as with
`+cl_showfps 3`.

#### Combining settings, a wrapper, and app arguments

```bash
MANGOHUD_CONFIG="cpu_temp,gpu_temp" mangohud %command% -novid +cl_showfps 3
```

This supplies settings to MangoHud, launches the app through it, and adds the app arguments. Use this example only with
an app that supports those arguments.

### Chaining multiple wrappers

Compatible wrappers can be placed one after another. Their position determines which tool launches which command:

```bash
MANGOHUD_CONFIG="cpu_temp,gpu_temp" gamescope -f -- mangohud %command%
```

The `-f` argument belongs to gamescope, and its `--` separates its own options from the command it launches. The app is
launched once, through gamescope and then MangoHud. The environment variable is available to the launched processes.

The order matters: each wrapper must accept the command that follows it. `--` commonly marks the end of a tool's own
options, but support depends on the tool. Follow each tool's documentation when combining wrappers.

## Philosophy

This plugin is part one of my desire to make the best HTPC/Handheld experience easier to access for anyone using Big
Picture.

My HTPC uses a RDNA 3 GPU and frankly it bothers me immensely that AMD won't support FSR4 officially on my card, or on
my
Steam Deck.
Thankfully, thanks to the people working on OptiScaler, it's possible to mod FSR4 in games that support DLSS, XeSS or
FSR3 and it's a huge quality boost!

Modding OptiScaler/Lossless Scaling in games on the Steam Deck is usually done by using launch options which is not very
intuitive for an average user or someone new to PC Gaming (or even me even though I've been working with PCs for most
of my life now).

There's a UX problem for the average user when it comes to interacting with launch options and I don't blame anyone for
it. It's just tedious having to work
with them on handheld or controller.

At the end of the day, an average user simply wants to toggle features for a game easily or even better have them
available by default for ALL
games. That's what I aim to solve with this plugin.

Now, being able to enable/disable features quickly is already a huge step. Ideally, what comes next is a way to enable,
disable or edit features from an interface similar to AMD's Adrenalin software. I already tried to achieve something
similar on Windows with Auto Lossless Scaling for an easier Lossless Scaling integration. I think it can be done thanks
to the work of the Open Source community. My goal is to streamline the process and give Steam Big Picture the tools to
offer the best experience
to play games on regardless of your GPU.

## Development

The pnpm workspace uses Nx to run three projects.

- `apps/decky-plugin` contains the Decky frontend, host adapters and integration tests.
- `apps/desktop` contains the Tauri 2 desktop app and its React frontend built with Vite.
- `packages/launch-options-core` contains the headless services, state machines and unit tests.
  The plugin imports this workspace package directly. Rollup bundles it into the plugin.

The repository root remains the Decky package, with `plugin.json`, the release version in `package.json`,
the Python backend and the built frontend in `dist/`.

Before changing either app, read [Decky and desktop parity](docs/decky-desktop-parity.md)
for shared workflows, accepted differences and the Recipe store and Presets reference.

Use Node.js 24 and [pnpm](https://pnpm.io/installation#using-npm) 10.34.4. Run `pnpm install` from the
repository root, then run these commands from the same directory.

- `pnpm build` builds the Decky frontend. Use `pnpm watch` to rebuild on changes.
- `pnpm typecheck` checks TypeScript across all projects. Use `pnpm check:core` to check just the core.
- `pnpm format:check` checks formatting. Use `pnpm format` to apply fixes.
- `pnpm test` runs the full regression suite, including `tests/release-changelog.test.mjs` at the root.
- `pnpm exec nx test launch-options-core` runs the core unit tests in isolation.
- `pnpm test:e2e` runs the Portal, Hollow Knight and Google Chrome scenarios. See the
  [test guide](apps/decky-plugin/tests/e2e/README.md) for prerequisites, Steam Deck checks and launch log verification.

### Desktop development

The Tauri 2 app in `apps/desktop` adapts the Steam library editor from
`desktop-launch-options-poc` (commit `2bcd9447`) with a React and Chakra UI frontend.
**All apps** shows installed Steam apps and non-Steam shortcuts in a grid or list.
The **Steam** filter excludes shortcuts. Press **Ctrl+F** to search by name or
AppID, or sort by last played or name. Artwork comes from Steam's local cache. The badge
counts active launch options, including the original command. **Settings** controls sorting,
hierarchy, command visibility, automatic management, redistributables and theme.
The library refreshes in the background when you return to the grid or list,
select **All apps** or **Steam**, or bring the library window back into focus.

With **Auto-manage launch options** on, the desktop app checks for a
missing DLO command when you open or reload a game's details, choose
**Run** or change launch options. It can apply the launcher even before
you save your first selection. Linux shortcuts follow the same rules if
you enable their separate switch. Windows shortcuts keep direct arguments.
The app respects per-app opt-outs. It leaves existing launcher commands,
commands it can't identify and read-only fields alone. Browsing, searching
or refreshing the library never changes Steam launch options.

**Run** from the grid, list or details waits for pending edits and any
required launcher setup before using the system's `steam://` handler. If
saving or applying fails, the app cancels the launch. If **Inactive**
appears in details, choose **Apply DLO command** to retry.
Steam can take time to update **Last played**, so the library checks again
after a launch request.

By default, Launch Options starts in the system tray without opening a
window, appearing in the taskbar or dock, or taking focus. To open it,
click the tray icon, choose **Open Launch Options** from its menu or launch
the app again. The window returns to its saved size and position or opens
maximized if you left it that way. On Wayland, launching again may only
request attention. Use the tray or dock to bring the window forward.

In **Settings**, the three switches after **Theme** work independently.

- **Start minimized** applies the next time the app starts, whether you
  launch it yourself, the installer starts it or you sign in. Turn it off
  to open the window at startup. The tray icon stays available either way.
- **Close to tray** keeps the app running when you close the window. Turn
  it off to quit on close, or choose **Quit** in the tray menu to exit.
- **Start at login** controls whether the installed app starts when you
  sign in. If the app is already running, signing in leaves its window alone.

If the tray is unavailable, you can still change **Start minimized**.
When it’s on, the window starts minimized in the taskbar or dock instead.
**Close to tray** is disabled until the tray returns, so closing the
window quits the app.
The installed app and development build share one window per desktop
session. Quit the running app before switching builds.

Select a card to edit its launch options. In **Settings → Home tab**, choose
**Local** (the default) or **Active** for the next time you open an app.
Desktop and Decky remember this choice separately.
Use **Back to apps** to return to the same search
and view. The sidebar opens **Recipe store**, the global **Launch options** manager and
**Env. variable merges**. Each app has its own **Presets** page.
The desktop editor uses `launch-options-core` for option definitions, groups, dropdowns and
per-app selections. **Settings → Show commands** controls the command descriptions and defaults
to off. To edit a dropdown, open its **⋮** menu and choose **Edit**. Under **Dropdown values**
you can change the fallback, reorder values, or edit, duplicate or remove an individual value.
Value changes save independently of the common fields.

Expand **Current launch command** to see each part in **Pretty** or copy
the whole preview in **Inline**. If automatic management is on or the app
already uses the launcher, Python combines this app's draft options.
Otherwise you see the current manual command. Windows non-Steam shortcuts
always preview what **Apply** would write directly.

`%command%` stands for Steam's command unless an override replaces it.
Missing wrappers can appear here because the launcher checks for them
only at launch. Previewing never runs the displayed commands or saves
launch options.

On **Linux**, the packaged desktop app and the Decky plugin each bundle the same
[shared launchers](docs/shared-linux-runners.md). At startup, either app can install
`~/.dlo/run`, its Python files and `~/.dlor/run` offline. You can install compatible
versions in either order. Removing the plugin leaves the launchers, library
and original command history available to the desktop app and games.
The recipe cache remains in `~/.dlor/cache/`. Setup preserves custom or
newer scripts and reports conflicts.

On Linux, the managed Steam field is `~/.dlo/run %command%`.
The launcher reads the shared settings at game start, so later changes need
no rewrite of the Steam field. The preview uses `/usr/bin/python3` on Linux
and [bundled Python](docs/windows-python.md#managed-command-preview) on Windows x64.

On **Windows x64**, the [native launcher](docs/decky-desktop-parity.md#windows-x64)
uses the active Steam account and game ID at launch. On both platforms,
native development builds install missing launchers on a managed edit,
automatic Apply or one-time **Apply**. Installation and desktop startup
alone never change Steam's launch options.

On both platforms the following paths are relative to the user's home
directory (`%USERPROFILE%` on Windows). The account ID is the nonzero
decimal 32-bit Steam account ID used by `userdata`.

| Path | Contents |
| --- | --- |
| `.dlo/settings.json` | Shared catalog with `_dloVersion` set to `2` |
| `.dlo/stores/steam/<account-id>/settings.json` | App profiles for one Steam account |
| `.dlo/stores/steam/<account-id>/backups/<app-id>/*.txt` | Original launch options history for that app |
| `.dlo/debug.log` | Latest game launcher run across accounts |
| `.dlor/logs/run/` and `.dlor/cache/commands/` | Recipe logs and pinned helper cache |

Desktop keeps older local libraries when importing compatible profiles
and shows older local backups alongside new ones in **Original launch
options backups**. [Migrating settings](#upgrading-an-existing-library)
alone doesn't convert existing Steam fields.

In **Advanced**, **Apply** installs the managed command once for an eligible unmanaged app
even with automatic management on. It leaves that setting unchanged. Disable automatic
management before using **Revert** to restore the saved original or **Reset** to clear an
exact managed command when the original is empty. Disabling management alone leaves the
field unchanged. When you turn off the per-app **Disable** switch in **Advanced**,
Decky and desktop apply a missing launcher immediately if automatic management is on
for that app type and the field is safe to update. An empty field keeps your saved
Original. **Reset launch options selection** in **Advanced** or **Preset actions**
asks for confirmation before clearing only the app’s selections.

On **Windows x64 and Linux x86-64**, live edits require a signed-in Steam client with working IPC.
Changes apply immediately, though Steam's Properties window may display a cached value.
The app checks the account and previous options before saving through Steam. The private IPC
interfaces in `steamclient64.dll` and `linux64/steamclient.so` can change with Steam updates.

Live **non-Steam shortcut** editing also requires an existing local Steam `SharedJSContext`
for the same verified client and account. The shortcut identity and prior command must match.
The app never enables debugging or overwrites a live `shortcuts.vdf`.
If verification is unavailable, the shortcut stays read-only even when other apps are editable.
Fully exit Steam and choose **Refresh library** to edit it offline.

Linux launchers use Bash and system Python 3. Recipe helpers also use GNU coreutils,
`flock` from util-linux and `curl` for HTTPS downloads. Local options work offline.
A recipe pinned to a full commit can reuse a verified download offline. Unpinned
recipes request a fresh download each time. If the helper fails, the game still starts.

On Linux, the app detects native and Flatpak Steam. An isolated helper connects to the active client.
For Flatpak, it uses [flatpak enter](https://docs.flatpak.org/en/latest/flatpak-command-reference.html#flatpak-enter)
to run inside the matching Steam instance. The host needs the `flatpak` command and an executable
per-app cache directory. Managed writes check Bash, Python 3 and access to the same
`~/.dlo` directory in Steam's launch environment. Only commands using the recipe
launcher also need `~/.dlor` with write access for its cache. See
[Flatpak Steam setup](docs/shared-linux-runners.md#flatpak-steam) for the narrow
folder permissions. Fully exit and restart Steam after changing permissions.

If the status shows **Read-only**, verify that you're signed in to a single Steam client and choose
**Refresh library**. If IPC remains unavailable, fully exit Steam and refresh again to edit offline.
Closing Steam's window or switching to Offline Mode can leave the client running.

On either platform, offline saves update `localconfig.vdf` for Steam apps or `shortcuts.vdf` for
shortcuts in `userdata/<account-id>/config/`. The previous file is kept alongside it with a
`.bak` suffix. If the app cannot identify one account, it blocks the save.
Sign in to the intended account, exit Steam fully and refresh the library.

#### Run the app

Install Node.js 24, stable Rust via rustup and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform.

- **Windows x64** requires the MSVC Rust toolchain, Visual Studio Build Tools with **Desktop development with C++**,
  the Windows SDK and the Microsoft Edge WebView2 Runtime. Cargo fetches and verifies
  the pinned Python archive at build time. For an offline build, set
  [`DLO_WINDOWS_PYTHON_ZIP`](docs/windows-python.md#build) to a local copy.
- **Linux** requires WebKitGTK 4.1 and the native build dependencies. On Ubuntu 24.04, run

  ```sh
  sudo apt-get update
  sudo apt-get install build-essential pkg-config libwebkit2gtk-4.1-dev libssl-dev \
    libayatana-appindicator3-dev librsvg2-dev libxdo-dev bash python3 coreutils curl util-linux
  ```

From the repository root, install the workspace dependencies with pnpm 10.34.4
and start the desktop app. You can use Corepack to run the pinned pnpm version.

```sh
corepack pnpm install --frozen-lockfile
npm run dev
```

`npm run dev` is a shortcut for `npm run dev:desktop`. Both use the local
Tauri and Vite tools and work without pnpm on your PATH after installation.
The pnpm equivalents are `pnpm dev` and `pnpm dev:desktop`.

Keep the command running while you develop. Vite serves the frontend on
port 1420 with hot module replacement, and Tauri rebuilds and restarts the
app when Rust files change.

On Linux, the development app registers a hidden, per-user launcher so GNOME
can identify its windows as **Launch Options** and display the app icon.
GNOME can take a few seconds to pick up the icon on the first run. The
development launcher uses the current executable and checkout’s icon and
leaves the installed launcher alone. Moving the checkout or changing Cargo’s
target directory updates the entry on the next run. To clean up after development,
remove `${XDG_DATA_HOME:-$HOME/.local/share}/applications/io.github.wurielle.launchoptions.dev.desktop`
if it is the generated file. The app preserves edited or unrelated entries
and reports conflicts in the terminal.

#### Preview the desktop editor in a browser

Run `pnpm dev:browser` from the repository root and open the printed `file:///…/open.html`
link in a local browser. That private file signs the tab into a loopback-only server. Keep
it private. The first run builds a separate Rust example. Orca is optional.

The preview reads the real Steam library, account, launch options and cached artwork using
the desktop backend. On Linux it also reads the shared catalog and the active account's
profiles and backup history.
Windows simulates direct writes and skips the installed launcher and account files.
The browser server runs the desktop preview code in its own isolated Python
process. Fixtures use a temporary home for displayed paths.
**Edits stay in server memory** and survive page reloads. Refresh reads untouched records
again. The preview cannot write to Steam or your runner, launch games or open folders.
Browser preferences are tab-local. To use only sample data and temporary files, run
`pnpm dev:browser --fixtures` instead.

Frontend changes reload the page. Restart for Rust changes. Press **Ctrl+C** to discard
session edits and remove the temporary folder, then close the tab. After a forced stop
you can remove the `dlo-browser-*` folder containing that session's `open.html`.

#### Test and build

From the repository root on either platform, run the tests and build a local debug app without installers.
The tests use fixtures and the build does not open the app. No Steam installation or account is required.

```sh
pnpm exec nx test desktop
pnpm exec nx run desktop:tauri-build --args="--debug --no-bundle -- --locked"
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml
```

The Tauri build runs `tsc --noEmit` and Vite before compiling the native executable into
`apps/desktop/src-tauri/target/debug/`. Use `pnpm exec nx build desktop` to check and build only the frontend
into `apps/desktop/dist/`. To build installers locally, run `pnpm exec nx run desktop:tauri-build`.

On Windows x64, `cargo test` runs both the game launcher and recipe helper
suites with bundled Python. See the [isolated launcher and shortcut checks](docs/windows-shortcut-validation.md).
On Linux x86-64,
the tests compile a mock Steam library with `cc` to exercise live saves and clears. To check discovery
and reads against a running, signed-in native or Flatpak Steam client, run this optional test locally.

```sh
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml live_linux_read -- --ignored
```

#### Download desktop test builds

[Desktop CI](.github/workflows/desktop.yml) runs on pull requests and pushes to `dev` or `main`
that change the desktop app, shared core, launchers or other paths listed in the workflow.

Open a [Desktop workflow run](https://github.com/Wurielle/decky-launch-options/actions/workflows/desktop.yml)
for a revision you trust. Under **Artifacts**, download and extract
`launch-options-<version>-windows-x64-unsigned-<sha>` (NSIS and MSI with bundled Python) or
`launch-options-<version>-linux-x64-unsigned-<sha>` (AppImage, deb and rpm). These
[test builds](docs/desktop-distribution.md#download-a-ci-build) include `sha256sums`,
are unsigned and require manual upgrades.

The [regular release workflow](docs/desktop-distribution.md#regular-releases)
uses the same checks to attach the unsigned installers and `sha256sums` to
the plugin release. The separate [signed update workflow](docs/desktop-distribution.md#prepare-a-signed-release)
only prepares artifacts for `desktop-vX.Y.Z` tags. Publishing those is manual.

### Steam Deck deployment

For packaging and deployment, also install the following tools.

* [Docker Engine](https://docs.docker.com/engine/install/)
* [just](https://github.com/casey/just)

1. **Configure deployment settings**

   Copy `.env` to `.env.local` and update with your Steam Deck details:
   ```bash
   cp .env .env.local
   ```
   Edit `.env.local` to match your Steam Deck's IP, user, etc.

1. **Set up SSH key authentication (to avoid password prompts)**
   ```bash
   # Generate SSH key if you don't have one
   ssh-keygen -t rsa -b 4096
   
   # Copy your SSH key to the Steam Deck (enter password once)
   ssh-copy-id -p <DECK_PORT> <DECK_USER>@<DECK_IP>

   # Add your SSH key to ssh-agent (run once per session)
   eval "$(ssh-agent -s)"
   ssh-add ~/.ssh/id_rsa
   ```

Run `just --list` to see the available commands. Use `just build` to build the plugin ZIP or
`just builddeploy` to build and deploy it to the Deck. Both run setup, which updates `@decky/ui` in `decky-plugin`.

### Debugging

* [Chrome Inspect](chrome://inspect/#devices)
    * Discover network targets
        * <DECK_IP>:8081

---
