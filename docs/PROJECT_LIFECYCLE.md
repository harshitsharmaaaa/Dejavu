# Project Lifecycle Intelligence (v0.4)

`classifyProject()` in `src/services/lifecycle.ts` is the single implementation used by the CLI and dashboard. It is an evidence-based classifier, not a productivity tracker.

| State | Rule |
| --- | --- |
| `active` | Meaningful observed activity within 3 days (projects, commits, branches, working-tree observations, activity events or sessions). |
| `paused` | Prior activity exists but none within the 3-day window. Never described as abandoned. |
| `waiting` | An associated local repository has an open PR with requested changes or failed checks. An open PR alone is not sufficient. |
| `dormant` | No meaningful recorded activity for more than 30 days. |
| `unknown` | Insufficient evidence; no state is forced. |

Thresholds are documented constants in `LIFECYCLE_THRESHOLDS`. Every result records a reason, supporting evidence with timestamps, confidence, freshness and missing sources.

```powershell
dejavu projects --attention       # waiting, then active, paused, dormant, unknown
dejavu project alpha --state      # classify and record one observation
dejavu project alpha --history    # milestones plus genuinely recorded state changes
```

State history is stored in `project_states`. No history is invented for periods before classifications were recorded. Excluded and opted-out projects always classify as `unknown` with an explicit missing-source note.
