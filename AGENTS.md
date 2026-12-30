# Repository guidance

## Orca coordination

Always use the `orchestration` skill.

- Coordinators delegate execution to Orca workers, manage scope and dependencies,
  verify worker reports against the request and summarize results and blockers.
- Dispatched workers complete and verify their own assignments and report back
  without delegating recursively.

## Decky and desktop parity

Read [Decky and desktop parity](docs/decky-desktop-parity.md) before changing
either app. Its accepted exceptions take precedence over the general parity
and wording rules here. Preserve them unless the user changes that decision.

Otherwise, make corresponding changes in both directions. Keep features,
behavior, defaults, workflows and recovery in sync. Use identical wording for
equivalent labels, descriptions, hints, validation, confirmations, errors and
empty states. Adapt controls and integrations to each host. Record newly
approved exceptions in the guide.

## Desktop behavior and design

- Use `origin/with-store` as the reference for Recipe store and Presets,
  subject to the parity guide’s required changes. Reuse shared
  logic in `packages/launch-options-core` and the desktop details page’s
  Chakra components and theme. Do not invent UX.
- Keep the Desktop views in OpenPencil in sync with UI changes. Include
  affected states and update message documentation with exact copy, triggers
  and actions. Verify the saved design against the rendered app. If blocked,
  report what remains out of sync and why.
- Keep UI copy store-neutral. Use the actual store name for its library filter
  and filtered heading in grid and list views. Keep `All apps` unfiltered.
  Preserve user content and necessary technical identifiers and paths.
- Apply edits immediately in auto-saving forms without redundant Done or Save
  footers. Preserve drafts on validation or save failure. Keep explicit
  submissions such as `Add launch option`. In `Edit group`, require Save and
  a second Save in the confirmation for rename, merge and ungroup. Enter in
  the text field, Escape and dismissal must never commit a group edit.
  Always confirm `Reset launch options selection` from either entry point.

## Desktop layout defaults

Use the existing shared styles and spacing tokens. Preserve intentional compact
controls, responsive layouts and tighter spacing within fields.

- Keep the sidebar visible and Settings pinned. Center the page spinner only
  within the content area. Use `StateMessage` for horizontally centered
  standalone messages, including wrapped lines. Keep labels and prose start-aligned.
- Use 24px (Chakra `6`) between details sections and between sidebar branding
  and navigation sections. Use 8px (`2`) between rows, sidebar buttons and
  each navigation heading and its first button. Reuse right-aligned details
  count badges with `bg.indicator` and `fg`.
- Match adjacent control heights (normally 40px). Vertically center visible
  text and icons, including select values and portalled menus. Preserve keyboard
  focus and wrapping. Align action menus to the trigger’s right edge
  (`bottom-end`) with collision handling. Keep menu labels start-aligned,
  menu and select items at least 32px tall, and tooltips at 14px type with
  6px padding on every side. Use the shared 12px dialog corners.

## Storage and verification

- On Linux, share Decky’s `~/.dlo/settings.json` and backup history. Managed
  launch options use the literal `~/.dlo/run %command%`. Preserve valid
  Decky launchers.
- On native Windows x64, provision the [bundled runtime](docs/windows-python.md)
  offline. Managed Steam games use the exact `windowsCommand` from
  `read_runner`. Only Windows non-Steam shortcuts write the composed command
  directly. Both use `.dlo/accounts/<activeUser>/settings.json` and history
  under that account in the Windows profile.
- On Linux and Windows desktop, keep the composed preview separate from the launcher.
  Preserve original commands. Only switch a game to the launcher on a managed
  edit or explicit **Apply**. Opening a desktop page must never write launch
  options. Never overwrite a running Steam client’s `shortcuts.vdf`.
- Run `pnpm dev:browser` from the root for browser testing. It reads the live
  library and keeps edits in memory. Use `pnpm dev:browser --fixtures` for
  sample data and temporary files. Never mutate real Steam, `~/.dlo`, `~/.dlor`
  or user data during verification.
