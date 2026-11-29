# Project Recall and Resume

Commands:

```powershell
dejavu recall [project]
dejavu recall --project <name>
dejavu recall --last
dejavu recall <project> --no-fresh --detailed
dejavu resume [project]
dejavu project <name> --history|--sessions|--prs|--timeline
```

## Recall output

Recall separates four kinds of information:

| Section | Meaning |
| --- | --- |
| **Historical** | Values read from the local index (identity, last branch, last indexed commit, sessions, events). |
| **Fresh** | A read-only Git observation performed at request time (`git status --porcelain=v1 -b`, `rev-parse HEAD`, `remote get-url`). Skipped with `--no-fresh`. |
| **Inferred** | Explicitly labelled inference rules, such as branch drift between indexed and fresh observations. |
| **Unavailable** | Facts that were not observed (remote URL, last commit, file events, sessions). |

Project selection is deterministic. An exact name or path match selects a project; multiple matches are listed with paths and **nothing is selected**. `--last` chooses the most recently active project and says so.

## Resume actions

`dejavu resume` prints explicit, allow-listed actions: open directory in Explorer, open terminal, open VS Code if detected, open GitHub repository, open associated PR, copy path, copy a read-only suggested command.

No process is launched unless you pass both `--action <kind>` and `--yes`. Stored commands are never executed automatically, no Git mutation is offered, and branches are never changed.

## Project history

`dejavu project <name> --history` constructs milestones only from observable events: first indexed activity, commits, PRs and the last recorded session. No artificial milestones are created. `--timeline` shows the full attributable event sequence; `--sessions` and `--prs` show associated records.
