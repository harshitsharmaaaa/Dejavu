# Session Intelligence

Commands: `dejavu sessions`, `dejavu sessions --today`, `dejavu sessions --project <name>`, `dejavu session last`, `dejavu session <id>`.

A session is reconstructed from observed session identifiers emitted by the PowerShell module and from events that explicitly reference those identifiers. It is not an arbitrary time bucket.

The synthetic `historical` group created by `dejavu init` when importing PSReadLine history is **not** an observed shell session: it can combine commands from multiple real sessions and its timestamps are labelled inferred. Treat it as an import group rather than a reconstructed session.

## Displayed information

- Session id, shell, start time, end time (if observed)
- Project and repository (via explicit event identifiers or command working directory)
- Branch (from attributable events)
- Commands, commits, file events and PR references
- A chronological timeline merging commands, commits, files and events

## Boundaries and duration

- `boundary=observed` means both start and end were captured.
- `boundary=inferred` means no end observation was captured.
- Duration with an observed end is labelled `observed span; not productive time`.
- Duration without an end is inferred from the last observed command and is labelled as including idle time.
- Missing or invalid timestamps produce `unavailable`, never zero.

Idle time, terminal shutdown and incomplete tracking are explicit caveats; duration is never presented as a productivity measurement.
