# Attention Center

`dejavu attention`, `dejavu attention --prs`, `dejavu attention --projects`, `dejavu attention --rules`.

The CLI, briefing and dashboard all call `services/attention.ts`. There is no separate TUI-only attention implementation.

## Documented rules

| Kind | Priority | Rule |
| --- | --- | --- |
| `failed-ci` | critical | Open PR with at least one check run concluding failure, cancelled, timed_out or action_required. |
| `changes-requested` | needs-attention | Open PR whose latest review decision is `CHANGES_REQUESTED`. |
| `awaiting-review` | informational | Open PR with `REVIEW_REQUIRED` or unknown review state. Unknown is **not** assumed blocked. |
| `pending-ci` | informational | Open PR with queued or in-progress checks. |
| `stale-sync` | needs-attention | GitHub data exists but synchronization is older than the threshold or was never recorded. |
| `git-sync-failure` | needs-attention | A Git sync checkpoint with `status=error`. |
| `collector-failure` | needs-attention | A collector checkpoint with `status=error`. |
| `database-warning` | critical | SQLite `quick_check` did not return `ok`. |
| `stale-project` | informational | No observed project activity within 14 days. Inactivity is **not** a delete recommendation. |

Every GitHub-derived item carries a last-synchronization time, a freshness classification and a stale label. Each item prints the exact rule that produced it with `--detailed`.
