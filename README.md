# DEJAVU v0.4.0

**Local-first developer activity intelligence for Windows.**

DEJAVU is your developer memory. It reconstructs, organizes and connects your terminal sessions, projects, Git activity and GitHub pull requests so you can answer: *what was I working on, what is the current state, what changed while I was away, and where should I continue?*

Version 0.4 adds **context intelligence**: deterministic, explainable contextual handoffs, project lifecycle states, Git worktree and branch intelligence, a fuller privacy control center, and accurate synchronization status. It remains local-first, privacy-conscious and usable without any AI API.

It runs entirely on your machine. No cloud telemetry, no analytics, no AI API, no stored GitHub tokens.

## Product preview

![DEJAVU v0.4.0 dashboard](docs/images/dashboard-v0.4.0.png)

The full-screen dashboard brings local projects, Git history, GitHub signals, terminal sessions, handoff context and attention items into one readable workspace.

## Why it exists

Terminal history, Git history and GitHub notifications live in separate places. DEJAVU joins them using explicit, attributable associations and preserves provenance and confidence for every observation. It reports missing data as missing — never as a successful empty result.

## Requirements

- **Windows 10/11 x64 only.** Linux, macOS, ARM64, Bash, Zsh and other platforms are not supported; the CLI fails early with an explicit message.
- Node.js 22 or newer (install once from nodejs.org; npm is bundled with Node.js)

Everything else is optional and detected automatically:

- Git for Windows — enables repository, branch and commit indexing. DEJAVU still runs without it.
- GitHub CLI (`gh`) — enables PR synchronization only when installed **and** authenticated (`gh auth login`).
- Windows PowerShell 5.1 or PowerShell 7 — enables opt-in continuous terminal tracking. Both ship with Windows; PowerShell 7 is not required.
- An interactive terminal — required only for the full-screen dashboard; all CLI commands work in non-TTY sessions.

No compiler, Python, Visual Studio Build Tools, global TypeScript, local development repository or prebuilt database is needed. `better-sqlite3` installs a Windows prebuilt addon automatically; DEJAVU has no install script and never compiles native code at install time.

## Installation

```powershell
npm install -g dejavu-terminal
dejavu --version
dejavu init
```

From a source checkout:

```powershell
npm ci
npm run build
node dist/index.js init
```

## Initialization

`dejavu init` walks through environment detection, explains exactly what continuous tracking collects, and asks for explicit consent before enabling shell integration. It then:

1. Initializes the SQLite database and applies numbered migrations.
2. Imports PSReadLine history (timestamps labelled **inferred** — never presented as exact).
3. Discovers projects under configured scan roots.
4. Indexes Git branches and commits with read-only commands.
5. Synchronizes PRs, reviews and CI checks through the authenticated `gh` CLI.
6. Configures tracking only if you opt in (marker-guarded, reversible PowerShell profile edits).

Safe non-interactive form:

```powershell
dejavu init --non-interactive --scan-root C:\dev --skip-github --skip-shell --skip-history
```

## Main commands

```powershell
dejavu                         # full-screen interactive dashboard (TTY only)
dejavu briefing                # daily developer briefing
dejavu briefing --weekly       # weekly briefing
dejavu handoff [--project <name>]  # structured contextual handoff (persisted locally)
dejavu recall [project]        # reconstruct project context
dejavu resume [project]        # safe, explicit resume options
dejavu attention               # prioritized attention center
dejavu projects --attention    # projects with evidence-based attention signals
dejavu project <name> --state  # lifecycle state with reason and evidence
dejavu project <name> --history # milestones and recorded state changes
dejavu worktrees [--all]       # read-only worktree relationships
dejavu branches --stale        # inactive branches (never a delete recommendation)
dejavu branches --diverged     # branches with ahead/behind divergence
dejavu prs --attention         # PR attention signals
dejavu contributions           # observed contribution metrics
dejavu search "auth" --type commit
dejavu sessions                # reconstructed sessions
dejavu report --weekly --format markdown
dejavu privacy                 # privacy audit with secret-safe stored-record scan
dejavu privacy preview         # what this machine is configured to collect
dejavu privacy exclude add <pattern> / list / remove <pattern>
dejavu privacy opt-out <project>   # stop tracking one project
dejavu sync --status           # last successful/attempted sync, partial work
dejavu doctor --verbose        # diagnostics plus sync and privacy preview
dejavu cleanup --dry-run       # retention preview
dejavu db stats                # database statistics
dejavu backup                  # WAL-safe backup
dejavu doctor                  # diagnostics
```

See [docs/CLI_REFERENCE.md](docs/CLI_REFERENCE.md) for all commands and options.

## Dashboard

`dejavu` opens a full-screen Ink TUI. Navigation digits `1`–`9` are preserved from v0.2; additional views use `b` (Briefing), `a` (Attention), `c` (Contributions), `v` (Privacy) and `d` (Database). See [docs/TUI_KEYBOARD.md](docs/TUI_KEYBOARD.md).

Views: Overview, Projects, Git, Pull Requests, Timeline, Search, Sessions, Briefing, Attention, Contributions, Privacy, Database, Settings, Diagnostics.

v0.4 enriches existing views without adding new sidebar entries: Overview shows the latest handoff and worktree count; Projects show lifecycle state; Briefing includes continuation steps; Privacy shows actual collection configuration and exclusions; Diagnostics show sync checkpoint health. Navigation digits and responsive width behaviour are unchanged.


## Screenshots / product tour

These are genuine captures of the v0.4.0 Ink terminal interface using an isolated local demo workspace. They show the current shell, navigation, data density and privacy boundaries.

### Activity and project context

![DEJAVU activity timeline](docs/images/activity-timeline-v0.4.0.png)

The timeline groups observed Git, GitHub, terminal and file events by local date, with source filters and attributable branches.

![DEJAVU Git workspace](docs/images/project-intelligence-v0.4.0.png)

The Git workspace surfaces indexed commits, branches and repository context without mixing local Git activity with GitHub metrics.

![DEJAVU briefing and handoff](docs/images/briefing-handoff-v0.4.0.png)

The briefing combines observed milestones, project branches, handoff context and evidence-based attention signals for continuing work.

### GitHub intelligence and recall

![DEJAVU pull request intelligence](docs/images/github-pull-requests-v0.4.0.png)

Pull requests show review state, CI state, freshness and filters together; unknown checks are never presented as passing.

![DEJAVU contribution intelligence](docs/images/github-contributions-v0.4.0.png)

Contribution reporting keeps GitHub activity and local Git commits separate and explains the observed-period heatmap.

![DEJAVU search and recall](docs/images/search-recall-v0.4.0.png)

Unified search recalls commits, pull requests and stored commands from the local SQLite activity store.

### Privacy and diagnostics

![DEJAVU privacy controls](docs/images/privacy-controls-v0.4.0.png)

The privacy view shows what this machine is configured to collect, what is never collected, retention and exclusions.

![DEJAVU diagnostics and sync health](docs/images/diagnostics-v0.4.0.png)

Diagnostics report database integrity, synchronization freshness, checkpoints, worktrees, handoffs and stored-record counts without destructive actions.

## Privacy

- Terminal **output** is never collected; only command text (redacted) and working directory.
- File contents are never collected; only paths and change types when monitoring is explicitly enabled.
- GitHub tokens are never stored; synchronization uses the `gh` CLI.
- Exclusions, redaction and retention are configurable via `dejavu config`.
- `dejavu privacy preview` reports actual collectors and settings; `dejavu privacy audit` scans stored records for suspected secrets without printing them.
- `dejavu privacy exclude` and `dejavu privacy opt-out` stop future collection before persistence. Existing records are never deleted silently; `dejavu privacy forget <project> --dry-run` previews explicit deletion and `--yes` applies it.
- Shell profile changes are marker-guarded, backed up and reversible with `dejavu shell disable`.

Full details: [docs/PRIVACY.md](docs/PRIVACY.md), [docs/PRIVACY_CONTROL.md](docs/PRIVACY_CONTROL.md) and `dejavu privacy`.

## Context intelligence in v0.4

- **Handoffs** (`dejavu handoff`) reconstruct working state, recent activity, GitHub context and possible next steps from observed evidence. Every important field carries a source, availability and a qualitative confidence level; missing sources are reported as unavailable.
- **Lifecycle** states (`active`, `paused`, `waiting`, `dormant`, `unknown`) are deterministic, explainable and never productivity scores.
- **Worktree intelligence** uses read-only `git worktree list --porcelain`; linked worktrees stay attached to their repository identity. No Git mutation is performed.
- **Sync status** (`dejavu sync --status`) distinguishes partial synchronization from success and never shows credentials.

See [docs/HANDOFF.md](docs/HANDOFF.md), [docs/PROJECT_LIFECYCLE.md](docs/PROJECT_LIFECYCLE.md), [docs/WORKTREES.md](docs/WORKTREES.md) and the [implementation plan](docs/v0.4-implementation-plan.md).

## Known limitations

- Handoffs cannot report activity that was never collected; absence of evidence is labelled unavailable, not treated as inactivity.
- GitHub context requires an authenticated GitHub CLI and a synchronized local repository identity; branch names alone never associate a PR.
- Lifecycle thresholds are intentionally simple; no task-level inference or productivity scoring is performed.
- Linked worktrees are discovered only for repositories already indexed locally; a repository with no Git metadata is reported as unavailable.
- Full-screen dashboard requires an interactive Windows terminal; CLI commands work in non-TTY sessions.

## Documentation

- [v0.4 implementation plan](docs/v0.4-implementation-plan.md) · [Handoff](docs/HANDOFF.md) · [Lifecycle](docs/PROJECT_LIFECYCLE.md) · [Worktrees](docs/WORKTREES.md) · [Privacy control](docs/PRIVACY_CONTROL.md)
- [v0.3 plan](docs/V0.3_PLAN.md) and [v0.3 architecture](docs/V0.3_ARCHITECTURE.md)
- [Briefing](docs/BRIEFING.md) · [Project recall](docs/PROJECT_RECALL.md) · [Attention](docs/ATTENTION.md)
- [Sessions](docs/SESSION_INTELLIGENCE.md) · [Contributions](docs/CONTRIBUTIONS.md) · [Search](docs/SEARCH.md)
- [Database](docs/DATABASE.md) · [Backup and restore](docs/BACKUP_RESTORE.md) · [Privacy](docs/PRIVACY.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md) · [Security](docs/SECURITY.md) · [Changelog](CHANGELOG.md)

## Troubleshooting

Run `dejavu doctor`. It reports healthy / warning / error / not-configured / unknown with actionable suggestions and a secret-leak check. See [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

## Uninstallation

```powershell
dejavu shell disable            # removes marker-guarded profile patches (reversible)
npm uninstall -g dejavu-terminal
```

The local database and config remain in `%APPDATA%\dejavu`. Remove that directory only after exporting a backup if you want to keep your history.

## License

MIT
