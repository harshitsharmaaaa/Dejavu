# CLI Reference

`dejavu` with no arguments opens the full-screen dashboard (interactive TTY only; otherwise a text summary is printed).

## Intelligence

| Command | Purpose |
| --- | --- |
| `briefing [--weekly] [--detailed] [--markdown]` | Daily/weekly observed briefing |
| `today [--detailed]` / `week [--detailed]` | Short aliases for the briefing |
| `summary [--weekly] [--detailed]` | Concise summary |
| `recall [project] [--project <name>] [--last] [--no-fresh] [--detailed]` | Project context reconstruction |
| `resume [project] [--last] [--action <kind>] [--yes]` | Safe resume options; explicit launch only |
| `attention [--prs] [--projects] [--rules] [--detailed]` | Prioritized attention center |
| `sessions [--today] [--project <name>] [--detailed]` | Session list |
| `session [id\|last]` | Session detail and timeline |
| `contributions [--year] [--repo] [--weekly] [--definitions]` | Contribution intelligence |
| `project <name> [--history] [--sessions] [--prs] [--timeline]` | Project context/history |
| `projects [--search]` | Project list |

## Git and GitHub

| Command | Purpose |
| --- | --- |
| `git` | Indexed Git overview |
| `git status [path]` | Fresh read-only working-tree observation |
| `git overview` | Read-only state for all repositories |
| `git changes` | Recorded working-tree observations |
| `branches [--all\|--stale\|--unmerged]` | Branch analysis |
| `commits [--last N] [--project]` | Indexed commits |
| `activity` | Cross-project Git events |
| `prs [--all\|--open\|--merged\|--closed\|--mine\|--attention\|--stale\|--review-requested\|--failed-checks]` | PR list |
| `pr <number>` | PR detail with reviews and checks |
| `sync [--github\|--git\|--ingest\|--all]` | Synchronize collectors |

## Search and reports

| Command | Purpose |
| --- | --- |
| `search <terms...> [--project --repo --type --after --before --branch --session --pr --limit]` | Unified search |
| `report [--weekly\|--monthly] [--project] [--format markdown\|json\|csv] [--output]` | Exportable report |
| `export [--format] [--weekly] [--backup] [--output]` | Redacted report or safe backup |

## Privacy, database and diagnostics

| Command | Purpose |
| --- | --- |
| `settings` / `config [--set key=value] [--yes] [--list]` | Configuration |
| `privacy` | Privacy audit |
| `cleanup [--dry-run] [--confirm] [--days] [--include-git]` | Retention management |
| `db stats\|optimize\|integrity` | Database maintenance |
| `backup [--output]` / `restore <file> [--yes]` | Backup and validated restore |
| `doctor` | Diagnostics with honest statuses |
| `init [--non-interactive --scan-root --skip-github --skip-shell --skip-history --enable-shell]` | Onboarding |
| `shell enable\|disable\|pause\|resume\|status\|ingest` | Shell tracking |
| `purge [--days] [--dry-run] [--yes]` | Explicit hard purge; requires `--yes` |
