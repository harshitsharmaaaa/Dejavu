# DEJAVU v0.5.0

**Local-first developer activity intelligence for Windows and macOS.**

DEJAVU is your developer memory. It reconstructs, organizes and connects your terminal sessions, projects, Git activity and GitHub pull requests so you can answer: *what was I working on, what is the current state, what changed while I was away, and where should I continue?*

Version 0.5 adds **native macOS support** for Apple Silicon (arm64) and Intel (x64): Zsh, Bash and Fish history import, opt-in shell hooks, an optional user-level LaunchAgent, platform diagnostics and the same SQLite schema, CLI and dashboard views. Windows behavior, PowerShell integration, PSReadLine import and database compatibility are preserved. v0.4 introduced context intelligence — deterministic, explainable contextual handoffs, project lifecycle states, Git worktree and branch intelligence, a fuller privacy control center, and accurate synchronization status. DEJAVU remains local-first, privacy-conscious and usable without any AI API.

It runs entirely on your machine. No cloud telemetry, no analytics, no AI API, no stored GitHub tokens.

## Product preview

![DEJAVU dashboard](docs/images/dashboard-v0.4.0.png)

The full-screen dashboard brings local projects, Git history, GitHub signals, terminal sessions, handoff context and attention items into one readable workspace. Screenshots in this README are genuine v0.4.0 captures; v0.5 preserves all views and adds platform diagnostics.

## Why it exists

Terminal history, Git history and GitHub notifications live in separate places. DEJAVU joins them using explicit, attributable associations and preserves provenance and confidence for every observation. It reports missing data as missing — never as a successful empty result.

## Requirements

- **Windows 10/11 x64** or **macOS on Apple Silicon (arm64) or Intel (x64)**. Linux and Windows ARM64 are not supported; the CLI fails early with an explicit message before loading native modules, creating data or editing profiles. npm metadata uses independent `os`/`cpu` allowlists, so Windows ARM64 installs may be accepted by npm and then rejected by the CLI (Linux is rejected at install).
- Node.js 22 or newer (install once from nodejs.org; npm is bundled with Node.js)

Everything else is optional and detected automatically:

- Git — Git for Windows on Windows, or Xcode Command Line Tools/Homebrew `git` on macOS. Enables repository, branch and commit indexing; DEJAVU still runs without it.
- GitHub CLI (`gh`) — enables PR synchronization only when installed **and** authenticated (`gh auth login`). DEJAVU reuses your existing `gh` session and never stores credentials.
- Shell integration:
  - **Windows:** Windows PowerShell 5.1 or PowerShell 7 (both ship with Windows; PowerShell 7 is not required).
  - **macOS:** Zsh, Bash or Fish for opt-in continuous tracking. Native history files are imported during `init` even without installing hooks. Zsh is the macOS default; Fish is optional.
- An interactive terminal — required only for the full-screen dashboard; all CLI commands work in non-TTY sessions.

No compiler, Python, Visual Studio Build Tools, Xcode, global TypeScript, local development repository or prebuilt database is needed. `better-sqlite3` ships N-API prebuilds for Windows x64, macOS arm64 and macOS x64 inside its npm package; DEJAVU has no install script and never compiles native code at install time.

## Installation

macOS (Zsh/Bash):

```bash
npm install -g dejavu-terminal
dejavu --version
dejavu init
```

Windows (PowerShell):

```powershell
npm install -g dejavu-terminal
dejavu --version
dejavu init
```

From a source checkout:

```bash
npm ci --ignore-scripts
npm run build
node dist/index.js init
```

(On Windows the same `npm ci --ignore-scripts` command works in PowerShell/cmd; no compiler is required.)

## Initialization

`dejavu init` walks through environment detection, explains exactly what continuous tracking collects, and asks for explicit consent before enabling shell integration. It then:

1. Initializes the SQLite database and applies numbered migrations.
2. Imports native shell history (PSReadLine on Windows; Zsh, Bash and Fish history on macOS). Timestamps are labelled **observed** only when the shell history format recorded them, otherwise **inferred** — never presented as exact.
3. Discovers projects under configured scan roots.
4. Indexes Git branches and commits with read-only commands.
5. Synchronizes PRs, reviews and CI checks through the authenticated `gh` CLI.
6. Configures tracking only if you opt in (marker-guarded, reversible PowerShell profile edits on Windows; marker-guarded, backed-up Zsh/Bash/Fish hook snippets on macOS).

On macOS, `dejavu init` never installs a background launch agent. The optional LaunchAgent is only created by the explicit `dejavu background enable` command.

Safe non-interactive forms:

```bash
dejavu init --non-interactive --scan-root ~/Developer --skip-github --skip-shell --skip-history
```

```powershell
dejavu init --non-interactive --scan-root C:\dev --skip-github --skip-shell --skip-history
```

## Main commands

```bash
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
dejavu pr followups            # PR conversations needing you (replies, mentions, threads)
dejavu pr conversations        # every tracked PR conversation with its status
dejavu pr conversation <PR>    # read a full PR thread
dejavu pr reply <id> "text"    # preview a reply (--yes posts it)
dejavu pr comment <PR> "text"  # preview a new PR comment (--yes posts it)
dejavu pr threads <PR>         # review feedback and unresolved threads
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
dejavu shell enable|disable|pause|resume|status|ingest  # shell tracking
dejavu background enable|disable|status                 # optional macOS LaunchAgent (no-op text on Windows)
```

See [docs/CLI_REFERENCE.md](docs/CLI_REFERENCE.md) for all commands and options.

### PR conversations and follow-ups

DEJAVU tracks the conversations you participate in across GitHub — not just PRs you authored. Synchronization discovers PRs where you authored, commented, reviewed, or were mentioned, then stores general comments, inline review comments, review submissions, and GraphQL review-thread resolution state locally (secret-redacted; tokens are never stored). Comments posted directly on GitHub are discovered the same way as comments posted through DEJAVU.

```bash
dejavu pr followups            # inbox: ACTION REQUIRED / REPLIES / NEEDS REVIEW / AWAITING / STALE / RESOLVED
dejavu pr followups --refresh  # fetch updates first, then show the inbox
dejavu pr conversations        # all tracked conversations with statuses
dejavu pr conversation owner/repo#123
dejavu pr threads owner/repo#123
dejavu pr reply 123456789 "Thanks — fixed in abc1234."          # preview only
dejavu pr reply 123456789 "Thanks — fixed in abc1234." --yes    # post for real
dejavu pr comment owner/repo#123 "Added the missing test." --yes
dejavu pr review owner/repo#123 --event approve --message "LGTM" --yes
dejavu pr sync                 # incremental conversation fetch (add --full to reconcile edits/deletions; --limit 0 = all PRs)
dejavu pr snooze <conversation-key> --hours 24   # local-only inbox state
```

Statuses are **deterministic** — derived from authorship, ordering, @mentions, direct-reply links, thread resolution, PR state, and the latest review decision per reviewer. A comment waiting on a maintainer is `awaiting_response`, never "action required"; ambiguous group activity is `needs_review` rather than a guessed intent. The daily briefing (`dejavu briefing`) includes a PR follow-ups summary, and `dejavu sync --github` (including scheduled runs) refreshes conversations incrementally. Nothing is ever posted automatically: reply/comment/review commands preview first and require `--yes`.

In the dashboard, press **F** for the PR Follow-ups view: grouped conversations, Enter opens the full thread, and **R** opens the reply composer (type → Enter previews → Y posts to GitHub). The composer never posts without your explicit confirmation.

### macOS background service (optional)

DEJAVU never schedules background work by default. If you want periodic local sync on macOS, opt in explicitly:

```bash
dejavu background enable --interval 60   # writes ~/Library/LaunchAgents/dev.dejavu.sync.plist and loads it for your user
dejavu background status                 # shows installed/loaded state and plist path
dejavu background disable                # unloads and removes the plist
```

The LaunchAgent runs as your logged-in user via `launchctl` without `sudo`, root privileges, Full Disk Access or other macOS privacy permissions. The plist includes only the `PATH` captured from the process running `background enable` (not necessarily a login-shell `PATH`) and the selected `APPDATA` data-directory override (no other environment variables or secrets) so `node` and tools such as `gh` resolve using that captured `PATH`; it is a plain XML file you can inspect or delete. Each scheduled run executes `sync --all --scheduled`; when `gh` is authenticated and `github.autoSync` is enabled (the default), those runs refresh GitHub PR/review/check metadata without another invocation. Set `github.autoSync=false` to skip scheduled GitHub discovery (explicit `sync --github` still runs). `background enable` verifies that launchd actually loaded the job; if `launchctl bootstrap` fails it reports the error, exits non-zero and leaves the plist for inspection or later removal with `background disable`. `background disable` verifies the job is no longer loaded and reports failure if launchd still holds it.

## Dashboard

`dejavu` opens a full-screen Ink TUI. Navigation digits `1`–`9` are preserved from v0.2; additional views use `b` (Briefing), `a` (Attention), `c` (Contributions), `v` (Privacy), `d` (Database) and `F` (PR Follow-ups). See [docs/TUI_KEYBOARD.md](docs/TUI_KEYBOARD.md).

Views: Overview, Projects, Git, Pull Requests, PR Follow-ups, Timeline, Search, Sessions, Briefing, Attention, Contributions, Privacy, Database, Settings, Diagnostics.

v0.4 enriches existing views without adding new sidebar entries: Overview shows the latest handoff and worktree count; Projects show lifecycle state; Briefing includes continuation steps; Privacy shows actual collection configuration and exclusions; Diagnostics show sync checkpoint health. v0.5's Diagnostics view additionally reports OS/architecture, active and detected shells, collector health (hooks, spool, checkpoint source), GitHub connection and last sync, permission model (user-only, no root/Full Disk Access), and optional background service state. Navigation digits and responsive width behaviour are unchanged.

## Screenshots / product tour

These are genuine captures of the v0.4.0 Ink terminal interface using an isolated local demo workspace. They show the shell, navigation, data density and privacy boundaries; v0.5 keeps the same layout with platform-aware labels.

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
- GitHub tokens are never stored; synchronization uses the `gh` CLI and its existing authentication store (macOS Keychain on macOS).
- Exclusions, redaction and retention are configurable via `dejavu config`.
- `dejavu privacy preview` reports actual collectors and settings; `dejavu privacy audit` scans stored records for suspected secrets without printing them.
- `dejavu privacy exclude` and `dejavu privacy opt-out` stop future collection before persistence. Existing records are never deleted silently; `dejavu privacy forget <project> --dry-run` previews explicit deletion and `--yes` applies it.
- macOS shell hooks redact secrets in a generated Node helper before appending to the local JSONL spool, honor exclusions and project opt-outs before writing, and check a pause file on every event. Ingestion redacts again before SQLite persistence.
- Shell profile changes are marker-guarded, backed up to `<rc>.dejavu-backup`/`<profile>.dejavu-backup` and reversible with `dejavu shell disable`. On macOS, disabling also removes the generated helper/hook files (backups remain) and stops already-open shells immediately via fail-closed config gating; it never writes when config is missing/invalid, tracking is off/disabled, shell integration is off, or tracking is paused.
- macOS requires no root/sudo, Full Disk Access, Accessibility or Automation permission. The optional LaunchAgent is user-level, explicitly enabled, and its plist forwards only `PATH` and the selected `APPDATA` override.
- Data lives under `~/Library/Application Support/dejavu` on macOS (and `%APPDATA%\dejavu` on Windows); `APPDATA` can override the location on any platform.

Full details: [docs/PRIVACY.md](docs/PRIVACY.md), [docs/PRIVACY_CONTROL.md](docs/PRIVACY_CONTROL.md), [docs/MACOS_ARCHITECTURE.md](docs/MACOS_ARCHITECTURE.md) and `dejavu privacy`.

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
- Native shell history does not record working directory or exit status; imported historical commands leave those fields empty instead of fabricating values. Bash timestamps are observed only when the history file contains `#<epoch>` lines; otherwise file mtime is used and labelled inferred. Live Bash hook timestamps are completion-time `observed`; commands skipped/deduplicated by `HISTCONTROL` (`ignoredups`, `erasedups`, `ignorespace`, `ignoreboth`) may be missing or delayed in the live stream. Live Bash/macOS hooks attribute commands to the pre-command working directory.
- Fish is not installed by default on macOS; its history file is still imported when present, and hook integration is only offered/configured for shells present or explicitly requested. Fish hook syntax/execution is tested when `fish` is available.
- macOS shell hooks invoke Node from the interactive shell environment; keep `node` available on your login shell `PATH` for prospective capture.
- The LaunchAgent depends on a logged-in GUI launchd session; in restricted/headless environments `launchctl bootstrap` may fail and the command reports that honestly instead of claiming success.
- `.dejavu-backup` files are intentionally retained after `shell disable` for rollback/inspection; remove them manually if you do not want them kept. A shell rc file that did not exist before `shell enable` is left as an empty file after `shell disable` rather than deleted, and a pre-existing rc file without a trailing newline keeps a trailing newline afterwards.
- On case-sensitive APFS volumes, path matching remains conservative (normalized lowercase comparison), matching the Windows behavior.
- Full-screen dashboard requires an interactive terminal (Windows Terminal/PowerShell on Windows; Terminal.app, iTerm2 or another TTY-capable terminal on macOS); CLI commands work in non-TTY sessions.
- PR conversation tracking requires an authenticated GitHub CLI. General (issue) comments have no threaded-reply API on GitHub, so `pr reply` posts those as new PR comments; inline review replies post in-thread. Review-thread *resolution* comes from GraphQL when available — without it threads are grouped from comment reply links and resolution stays unknown (never guessed from code changes). Incremental sync cannot observe deletions older than its cursor; `dejavu pr sync --full` reconciles them.

## Documentation

- [macOS architecture and compatibility audit](docs/MACOS_ARCHITECTURE.md) · [v0.5.0 release notes](docs/RELEASE_NOTES_v0.5.0.md)
- [v0.4 implementation plan](docs/v0.4-implementation-plan.md) · [Handoff](docs/HANDOFF.md) · [Lifecycle](docs/PROJECT_LIFECYCLE.md) · [Worktrees](docs/WORKTREES.md) · [Privacy control](docs/PRIVACY_CONTROL.md)
- [v0.3 plan](docs/V0.3_PLAN.md) and [v0.3 architecture](docs/V0.3_ARCHITECTURE.md)
- [Briefing](docs/BRIEFING.md) · [Project recall](docs/PROJECT_RECALL.md) · [Attention](docs/ATTENTION.md)
- [Sessions](docs/SESSION_INTELLIGENCE.md) · [Contributions](docs/CONTRIBUTIONS.md) · [Search](docs/SEARCH.md)
- [Database](docs/DATABASE.md) · [Backup and restore](docs/BACKUP_RESTORE.md) · [Privacy](docs/PRIVACY.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md) · [Security](docs/SECURITY.md) · [Changelog](CHANGELOG.md)

## Troubleshooting

Run `dejavu doctor`. It reports healthy / warning / error / not-configured / unknown with actionable suggestions and a secret-leak check. On macOS, `dejavu doctor` reports OS/architecture, active shell, shell integration state, collector health, GitHub connection, optional background agent state, and confirms that no root or Full Disk Access permissions are required. See [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

## Uninstallation

macOS (Zsh/Bash):

```bash
dejavu background disable        # unloads and removes the optional LaunchAgent plist if installed
dejavu shell disable             # removes marker-guarded hook snippets and generated hook files (backups remain)
npm uninstall -g dejavu-terminal
```

Windows (PowerShell):

```powershell
dejavu shell disable             # removes marker-guarded profile patches (reversible)
npm uninstall -g dejavu-terminal
```

The local database and config remain in `~/Library/Application Support/dejavu` on macOS or `%APPDATA%\dejavu` on Windows. Remove that directory only after exporting a backup if you want to keep your history.

## License

MIT
