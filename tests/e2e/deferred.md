# Deferred regression probes

These cases were still reproducible in the review of the Quick Select builds. They are outside the passing automated scenarios. Retest against the parent and candidate using disposable fixtures only. Use simulated Steam callbacks and memory settings for the timing cases. Never execute a wrapper or import malformed data into a real library. The numbers refer to round 8.

## P1 · Original or another game's effective command can change

| Case           | Reproduction                                                                                                                                                                        | Required result                                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 3 · With-store | Recover a recipe that moves A from Quality to FPS while B leaves FPS for Render. Repeat with Quality and FPS swapped. Inspect an unrelated and a new game before Apply.             | Preserve both inherited commands when no original member stays in its destination.                                |
| 4 · Revert     | Start with a managed field and saved Original. On Revert, deliver a newer wrapped command to the page, then acknowledge the earlier write only to the setter.                       | Keep Original while the latest Steam field differs.                                                               |
| 5 · Wrapper    | Feed the adapter a Bash command that stores the launcher in an array and executes the expanded array. Repeat with a guarded variable expansion. Call Set with an existing Original. | No capture of the wrapper, history entry or replacement of Original. A path passed as ordinary data stays usable. |
| 6 · With-store | Recover a recipe that converts a local unchecked toggle into the only member of a new dropdown. Compare an untouched game and a new profile before Apply.                           | Neither game activates the former toggle. Also check an explicit Off against a populated destination.             |

## P2 · Recovery and validation

| Case             | Reproduction                                                                                                                                                                     | Required result                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 7 · Create       | Hold a Create save, observe a replacement library, then expose a provisional row while repair is pending. Finish repair without that row. Repeat in both managers.               | Preserve the draft and withhold the submitted callback until the row is durable.       |
| 8 · Recipe names | Review two options with numeric names and reopen the app page.                                                                                                                   | Reject invalid names before persistence and keep the page sortable.                    |
| 9 · Value IDs    | Review options with numeric and string Value IDs, then open both Create and Edit.                                                                                                | Reject malformed IDs and keep both editors usable.                                     |
| 10 · Handoff     | Dismount with a manually wrapped field. Delay the restore reply past five seconds, reload and then release it. Repeat with a missing startup acknowledgement followed by Revert. | Keep the manual wrapper when intended and never resurrect it after a confirmed Revert. |
| 11 · Opt-out     | During startup, delay details and hold an unrelated save. Load an external opt-out with unchanged Original, then release details before the save.                                | No automated Steam write after observing the opt-out.                                  |

## P3 · Visible state

| Case          | Reproduction                                                                                                                                          | Required result                                         |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 12 · Apply    | Compare a Bash executable file check using brackets with its equivalent `test -x` predicate. Pass the game through without executing the tested path. | Both data-only checks allow Apply.                      |
| 13 · Priority | Hold a name edit until settings become read-only. Type 55 in Priority, blur and reject the pending save.                                              | Display the persisted priority again after the refusal. |

When fixing a case, add an executable assertion for the expected result, verify it fails on the affected revision and move the case into the automated coverage list.
