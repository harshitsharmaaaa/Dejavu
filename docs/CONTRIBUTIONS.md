# Contribution Intelligence

`dejavu contributions`, `--year <year>`, `--repo <repository>`, `--weekly`, `--definitions`.

## Exact definitions

| Metric | Definition | Source |
| --- | --- | --- |
| PRs opened | `created_at` inside the selected period | GitHub |
| PRs merged | `merged_at` inside the period | GitHub |
| PRs closed | `closed_at` inside the period and not merged | GitHub |
| Reviews submitted | `reviews.submitted_at` inside the period | GitHub |
| Review comments | Reviews with a persisted comment body; unavailable when the API did not include it | GitHub |
| Commits | Locally indexed commits by `committed_at` | local Git |
| Repositories | Distinct repositories in PRs, reviews or local commits | both |

GitHub activity and local Git activity are reported separately and are never summed into a single productivity score. PR count is not a universal productivity metric.

The report includes a repository breakdown, a period timeline (daily or weekly buckets) and a TUI heatmap built from actual observed activity. Empty days are not inflated.
