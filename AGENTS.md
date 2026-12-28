# Repository guidance

## Orca coordination

Always use the `orchestration` skill.

- Coordinators delegate execution to Orca workers, manage scope and dependencies,
  verify worker reports against the request and summarize results and blockers.
- Dispatched workers complete and verify their own assignments and report back
  without delegating recursively.

## Decky and desktop parity

The Decky plugin and desktop app provide the same functionality in different
environments. Unless the user explicitly requests a difference, keep features,
behavior, defaults, workflows and user-facing text in sync. When you add or
change something in either app, make the corresponding change in the other.

Use identical wording for equivalent actions and states, including labels,
terminology, descriptions, hints, validation messages, confirmations, errors,
empty states and other messages. Adapt presentation, controls and integrations
to each platform while preserving this parity.

## Desktop behavior and design

- Use `with-store` as the reference for Recipe store and Presets. Reuse shared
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
  footers. Commit group renames once on Enter or dismissal. Preserve drafts
  on validation or save failure. Keep explicit submissions such as
  `Add launch option` and required confirmations, including merge and ungroup.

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
  launch options use the literal `~/.dlo/run %command%`. The composed command
  is a preview. Preserve original commands and valid Decky launchers. Opening
  a page must not write launch options. Windows retains direct command writes.
- Run `pnpm dev:browser` from the root for browser testing. It reads the live
  library and keeps edits in memory. Use `pnpm dev:browser --fixtures` for
  sample data and temporary files. Never mutate real Steam, `~/.dlo` or
  user data during verification.
