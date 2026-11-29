# Developer Briefing

Commands: `dejavu briefing`, `dejavu briefing --weekly`, `dejavu today`, `dejavu week`, `dejavu summary`, `dejavu summary --weekly`.

`--detailed` expands milestones, attention items and the timeline. `--markdown` renders Markdown for pasting elsewhere. Reports with JSON/CSV are available via `dejavu report`.

## What it reconstructs

- **Activity overview** — projects, repositories, commits, PRs opened/merged, reviews, sessions, file events, command records, and an observed-event distribution by source.
- **Project breakdown** — name, repository, last observed activity, observed branch, commits, associated PRs, sessions and file activity.
- **Milestones** — commits, PR opened/merged, reviews submitted, first branch observations and project activity, each with source, association and confidence.
- **Attention** — from the shared attention engine (see [ATTENTION.md](ATTENTION.md)).
- **Activity timeline** — chronological observed events with association and confidence.

## Accuracy rules

- Command counts are explicitly **not** a productivity measure.
- Descriptions are built only from observed events; no narrative is invented.
- Zero file events are labelled as possibly incomplete coverage, not "no files changed".
- All timestamps are stored in canonical UTC and displayed in local time.
- Missing GitHub data is reported as unavailable, not as zero activity or success.

Both CLI and TUI call `services/briefing.ts`; there is one aggregation implementation.
