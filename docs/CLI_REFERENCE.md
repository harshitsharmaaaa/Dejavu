# CLI Reference

`dejavu` with no arguments opens the full-screen dashboard (interactive TTY only; otherwise a text summary is printed).

## Intelligence

| Command | Purpose |
| --- | --- |
| `briefing [--weekly] [--detailed] [--markdown]` | Daily/weekly observed briefing |
| `today [--detailed]` / `week [--detailed]` | Short aliases for the briefing |
| `summary [--weekly] [--detailed]` | Concise summary |
| `recall [project] [--project <name>] [--last] [--no-fresh] [--detailed]` | Project context reconstruction |
| `resume [project] [--project <name>] [--last] [--action <kind>] [--yes]` | Safe resume options; explicit launch only |
| `handoff [project] [--project <name>] [--no-store]` | Structured contextual handoff; persisted unless `--no-store` |
| `attention [--prs] [--projects] [--rules] [--detailed]` | Prioritized attention center |
| `sessions [--today] [--project <name>] [--detailed]` | Session list |
| `session [id\|last]` | Session detail and timeline |
| `contributions [--year] [--repo] [--weekly] [--definitions]` | Contribution intelligence |
| `project <name> [--history] [--state] [--sessions] [--prs] [--timeline]` | Project context, lifecycle state and recorded state history |
| `projects [--search] [--attention]` | Project list; `--attention` prioritizes evidence-based signals |

## Git and GitHub

| Command | Purpose |
| --- | --- |
| `git` | Indexed Git overview |
| `git status [path]` | Fresh read-only working-tree observation |
| `git overview` | Read-only state for all repositories |
| `git changes` | Recorded working-tree observations |
| `branches [--all\|--stale\|--unmerged\|--diverged]` | Branch analysis; `--diverged` shows ahead/behind relationships |
| `worktrees [--all]` | Read-only worktree discovery (`--all` includes unavailable records) |
| `commits [--last N] [--project]` | Indexed commits |
| `activity` | Cross-project Git events |
| `prs [--all\|--open\|--merged\|--closed\|--mine\|--attention\|--stale\|--review-requested\|--failed-checks]` | PR list |
| `pr <number>` | PR detail with reviews and checks |
| `sync [--github\|--git\|--ingest\|--all\|--status]` | Synchronize collectors; `--status` is read-only health output |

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
| `privacy [--audit]` | Privacy audit plus secret-safe stored-record scan |
| `privacy preview` | Actual collection configuration and collector availability |
| `privacy exclude list\|add <pattern>\|remove <pattern>` | Manage pre-persistence exclusions |
| `privacy opt-out <project> [--remove]` | Stop or resume tracking a project |
| `privacy forget <project> [--dry-run] [--yes]` | Preview and explicitly delete a project's collected records |
| `cleanup [--dry-run] [--confirm] [--days] [--include-git]` | Retention management |
| `db stats\|optimize\|integrity` | Database maintenance |
| `backup [--output]` / `restore <file> [--yes]` | Backup and validated restore |
| `doctor [--verbose]` | Diagnostics; `--verbose` adds sync status and privacy preview |
| `init [--non-interactive --scan-root --skip-github --skip-shell --skip-history --enable-shell]` | Onboarding |
| `shell enable\|disable\|pause\|resume\|status\|ingest` | Shell tracking (PowerShell integration on Windows; opt-in Zsh/Bash/Fish hooks on macOS) |
| `background enable [--interval <minutes>]\|disable\|status` | Optional macOS LaunchAgent for scheduled local sync (never installed automatically; verifies load/unload state and exits non-zero on failure; no-op text on Windows) |
| `purge [--days] [--dry-run] [--yes]` | Explicit hard purge; requires `--yes` |

## v0.4 examples (PowerShell)

```powershell
dejavu handoff
dejavu handoff --project dejavu-terminal
dejavu projects --attention
dejavu project dejavu-terminal --state
dejavu project dejavu-terminal --history
dejavu worktrees --all
dejavu branches --diverged
dejavu privacy preview
dejavu privacy audit
dejavu privacy exclude add secrets
dejavu privacy exclude list
dejavu privacy exclude remove secrets
dejavu privacy opt-out experiments
dejavu privacy forget experiments --dry-run
dejavu sync --status
dejavu doctor --verbose
```

Command effects in this section:

- **Write local intelligence records:** `handoff` (unless `--no-store`), `project --state`, and `worktrees` (persists read-only worktree observations).
- **Change local configuration:** `privacy exclude add`, `privacy exclude remove`, and `privacy opt-out`.
- **Read-only:** `projects --attention`, `branches --diverged`, `privacy preview`, `privacy audit`, `privacy exclude list`, `privacy forget --dry-run`, `sync --status`, and `doctor --verbose`.
- **Destructive (explicit confirmation only):** `privacy forget <project> --yes`, after its `--dry-run` preview.
