# Changelog

All notable changes are documented here. v0.3 was the Developer Intelligence Upgrade; v0.4 is the Context Intelligence Upgrade; v0.5 adds native macOS support.

## 0.5.0

### Added
- Native macOS support for Apple Silicon (arm64) and Intel (x64) with platform detection and early rejection of unsupported platforms (Linux, Windows ARM64).
- Platform adapter abstraction (`src/platform/`) exposing capabilities, shell integration, spool paths/checkpoint source, native history collectors, default scan roots and optional background service management. Windows behavior is delegated to the existing PowerShell implementation.
- Native macOS shell history import:
  - Zsh `$HISTFILE`/`$ZDOTDIR/.zsh_history`/`~/.zsh_history`, including extended `: <epoch>:<elapsed>;command` timestamps, multiline entries and plain-history inferred timestamps.
  - Bash `$HISTFILE`/`~/.bash_history`, including `#<epoch>` timestamps when present and backslash multiline continuations.
  - Fish `$XDG_DATA_HOME/fish/fish_history`/`~/.local/share/fish/fish_history` with `- cmd:`/`when:` blocks.
  - Parsing is pure text (imported commands are never executed), redacts secrets before persistence, deduplicates, never fabricates cwd/exit status, and labels timestamps `observed` only when the history format recorded them.
- Opt-in macOS shell hooks for Zsh, Bash and Fish (`dejavu shell enable|disable|pause|resume|status|ingest`): generated Node helper and hook scripts under `<dataDir>/shell/hooks/`, marker-guarded rc snippets (`# >>> DEJAVU:START >>>` / `# >>> DEJAVU:END <<<`) with no extra blank lines, byte-exact restore for newline-terminated rc files (a non-newline-terminated profile gains its minimal separating trailing newline; a profile created from scratch remains as an empty file), one-time `.dejavu-backup`, idempotent enable and clean removal. `disable` removes marker blocks and generated helper/hook files (and the hooks directory when empty; backups remain); the helper fails closed unless `tracking.enabled === true`, `tracking.paused !== true`, `tracking.shellIntegration !== false` and the pause file is absent, so already-loaded shells stop writing immediately after disable. The helper redacts secrets at capture time, honors exclusions/project opt-outs and pause state, and writes the existing JSONL spool schema with ingress checkpoint source `macos_shell_jsonl`. Bash hooks attribute command events to the pre-command working directory and preserve exit status (timestamps are completion-time `observed`; HISTCONTROL duplicate/ignored-space entries may be missed or delayed).
- Optional macOS LaunchAgent (`dejavu background enable|disable|status`) using label `dev.dejavu.sync` and `~/Library/LaunchAgents/dev.dejavu.sync.plist`, loaded as the logged-in user via `launchctl gui/<uid>` without `sudo`. The plist forwards only the `PATH` captured from the process running `background enable` (not necessarily a login-shell `PATH`; no other environment variables/secrets) and XML-escapes all values. Scheduled runs execute `sync --all --scheduled` and honor `github.autoSync=false` before GitHub discovery (explicit `sync --github` still runs). `enable` verifies `launchctl bootstrap` and loaded state and reports failure with a non-zero exit if loading fails; `disable` verifies launchd no longer reports the job loaded (including stray loads without a plist). Never installed by `init` and disabled by default.
- Platform-aware diagnostics and TUI snapshot fields for OS/architecture, active/detected shells, shell integration, collector health (hooks, spool, checkpoint source), GitHub connection/last sync, permission model and background service state.
- macOS default data directory `~/Library/Application Support/dejavu`; `APPDATA` remains an explicit override on every platform.
- macOS default scan roots (existing directories such as `~/Developer`, `~/Development`, `~/Projects`, `~/code`, `~/src`, `~/repos`, `~/workspace`, `~/Desktop`, `~/Documents`).

### Improved
- `dejavu init`, `status`, `shell`, `purge`, `sync`, `privacy`, diagnostics and TUI copy are platform-aware while Windows wording/behavior is preserved on Windows.
- POSIX spool locking publishes complete lock contents atomically via a private temp file and hard link, and serializes stale-lock reclamation with a short-lived recovery mutex that re-checks staleness before unlinking (malformed/empty locks get a 2-second grace). Windows keeps the existing `open('wx')` lock and PowerShell file-share recovery probe.
- Session `shell` values are derived from event/record shell instead of hard-coded `powershell`, so macOS sessions record `zsh`, `bash` or `fish`.
- CLI/TUI no longer require PowerShell on macOS; environment detection only probes PowerShell on Windows and detects macOS terminal applications and shells instead. `gh auth status` is trusted only on exit 0 and parsed without the false-positive substring match on "not logged into", so unauthenticated hosts are never reported as `@null`; `status`/`shell status` report integration as disabled rather than active when hooks are off.
- Unsupported-platform guard runs before dynamically importing the CLI graph, so Linux/Windows ARM64 hosts fail before native modules, profiles, database or data directories are touched.

### Compatibility and distribution
- `package.json` now declares `os: ["win32", "darwin"]`, `cpu: ["x64", "arm64"]`, version `0.5.0`, and updated description/keywords. Package name `dejavu-terminal`, bin `dejavu`, repository identity and website references are unchanged. npm `os`/`cpu` are independent allowlists, so npm metadata cannot exclude only `win32/arm64` while allowing `win32/x64`; Linux is rejected by npm, while Windows ARM64 may install and is then rejected by the CLI's early runtime guard before any data/profile work.
- No schema or migration changes: schema version remains 4. Existing Windows databases, migrations, FTS5 tables, WAL mode, checkpoint source `powershell_jsonl`, PowerShell module/profile markers and PSReadLine import behavior are unchanged.
- No new runtime dependencies and no install scripts; `better-sqlite3` continues to use bundled N-API prebuilds for Windows x64, macOS arm64 and macOS x64.
- CI adds macOS arm64 (`macos-15`) and Intel (`macos-15-intel`) jobs on Node 22/24 alongside the existing Windows job, plus macOS arm64 packaging/E2E steps on the already-acquired macOS arm64 Node 22 test job (avoiding a separate arm64 runner acquisition that timed out under hosted-runner capacity constraints during the v0.5.0 audit) and a macOS Intel packaging/E2E job (clean-prefix tarball install, native SQLite check and installed CLI/Git/backup/restore flow). Windows packaging/E2E is preserved.
- No release tag or npm publication was created by this branch.

### Privacy and security
- No terminal output, file contents, credentials, telemetry, AI API calls or imported-command execution were added.
- macOS hooks enforce secret redaction, exclusion/opt-out suppression and pause state before spool writes; ingestion redacts again before SQLite persistence.
- No macOS-specific permission (Full Disk Access, Accessibility, Automation) or root/sudo access is required; the LaunchAgent is opt-in and user-level.

### Tests
- Added macOS unit/integration coverage for history parsers/collectors (redaction, dedupe, timestamps, malformed/CRLF/multiline edge cases, large duplicated input, missing files), hook generation/rc patching/exact round-trip removal/idempotency, clean removal of generated files, fail-closed helper behavior when disabled/config-missing, hook helper capture-time redaction/exclusions/pause, interactive Bash pre-command cwd and zsh end-to-end hook execution, LaunchAgent plist generation/PATH-only XML escaping/status/enable/disable/failure paths with injected runner, platform paths and capabilities, macOS environment/diagnostics, init history import idempotency, POSIX spool lock stale recovery plus multi-process contention/atomic publication, env GitHub auth parsing without `@null`, TUI diagnostics rendering and CLI `background` registration.
- Updated/platform-guarded existing Windows-specific tests (`platform`, `powershell`, `history-import-ids`) while keeping them active on Windows.
- Local validation limitations: Windows x64 and macOS Intel execution is covered by CI matrices rather than local hardware; Fish was unavailable locally so its hook script is parser/unit-tested and runner syntax-checked when `fish` exists; real `launchctl` lifecycle was validated manually on macOS arm64 while CI uses injected-runner tests.

## 0.4.0

### Added
- Contextual handoff engine (`dejavu handoff`, `handoff --project`) with structured working state, recent activity, GitHub context, continuation recommendations, evidence, confidence and freshness; persisted in SQLite with transactional writes.
- Project lifecycle intelligence (`projects --attention`, `project --state`, `project --history`) with deterministic active/paused/waiting/dormant/unknown states and explainable evidence.
- Git worktree intelligence (`dejavu worktrees`, `--all`) using read-only porcelain metadata, plus `branches --diverged` upstream divergence.
- Privacy Control Center: `privacy preview`, `privacy audit`, `privacy exclude list|add|remove`, `privacy opt-out` and preview-first `privacy forget`.
- `dejavu sync --status` and `dejavu doctor --verbose` for synchronization health and actual configuration boundaries.
- v0.4 context information in existing Overview, Projects, Briefing, Privacy and Diagnostics dashboard views; no new sidebar entries.

### Improved
- Handoffs, lifecycle classification and worktree discovery honour exclusions and per-project opt-out before persistence.
- Redaction corpus extended for provider access keys, AWS key IDs and prefixed credential assignments.
- Branch analysis now reports upstream ahead/behind counts from one bounded read-only Git call.

### Fixed
- Partial GitHub synchronization no longer advances the checkpoint cursor; incomplete work is not marked as processed.
- A partial checkpoint can no longer be reported as a successful synchronization.
- `gh` subprocesses now hide console windows on Windows.

### Security and privacy
- New stored-record audit reports record type, safe identifier and location without displaying suspected secrets, and never rewrites records.
- No terminal output, file contents, tokens, cloud telemetry or AI API dependency was introduced.

### Compatibility
- Windows 10/11 x64 only; Node.js 22+; schema version 4 (additive migration, backward compatible with v0.3 databases).
- Version bumped to 0.4.0. No release tag or npm publication was created by this branch.

## 0.3.1

Stabilization release based on real-machine QA. No new features.

- Investigated repeated Timeline review entries: they are distinct GitHub review objects with stable review IDs, not duplicate ingestion. Timeline now shows review state and PR number so distinct reviews are distinguishable.
- Removed redundant review/check retrieval during PR discovery; sync now fetches them once and derives review decisions from the persisted review set. Repeated authenticated syncs produce identical row counts.
- Stopped using `PR.updated_at` to skip review/check enrichment, since reviews can change independently; checkpoints now record freshness without skipping required data.
- Cloned API records before enrichment to avoid mutating client-owned objects.
- Bound `gh` and `git` process output and duration.
- Fixed `recall --no-fresh`, which Commander parses as `fresh: false`.
- Corrected restore dry-run guidance to use `--yes`.
- Added regression tests for review identity, repeated sync, Timeline enrichment and terminal widths 180/150/120/96/90/70.

## 0.3.0

### Added
- Shared intelligence service layer (`src/services/`) used by both CLI and TUI: briefing, recall, attention, sessions, contributions, search, projects, git, privacy, database, reports and diagnostics.
- Developer briefing (`briefing`, `today`, `week`, `summary`) with overview, project breakdown, milestones, attention and timeline.
- Project recall and safe resume workflow with separated historical/fresh/inferred/unavailable sections.
- Attention engine with documented priority rules, freshness and non-PR signals.
- Session intelligence with observed/inferred boundary labels and timelines.
- Read-only Git status/branch intelligence; stale and unmerged detection.
- GitHub check-run and review normalization, sync checkpoints, incremental skip of unchanged PRs and partial-sync reporting.
- Contribution metrics with explicit definitions, repository breakdown and heatmap data.
- Unified search with FTS5 (LIKE fallback) and deterministic structured filters.
- Privacy audit, settings/config commands, retention dry-run, database stats/optimize/integrity.
- WAL-safe backup with metadata and validated, confirmation-gated restore.
- Markdown/JSON/CSV reports with redaction.
- Five service-backed TUI views (Briefing, Attention, Contributions, Privacy, Database).
- GitHub Actions CI for Windows and Ubuntu on Node.js 22.

### Fixed
- `dejavu export` no longer copies a live WAL database; it produces redacted reports or a safe backup.
- `withStore` now awaits async callbacks, fixing `dejavu sync` closing the database early.
- Re-importing commands no longer inflates session command counts.
- PSReadLine import timestamps are labelled inferred instead of being stamped "now".
- Author time and commit time are no longer conflated.
- All stored timestamps are normalized to canonical UTC (fixes day/week windows with `+05:30` offsets).
- Project discovery now recognizes a scan root that is itself a repository.
- Unknown review state is never reported as blocked.

### Changed
- CLI attention, briefing and dashboard now share one implementation of each rule.
- TUI search delegates to the unified search service.
- Version is 0.3.0; schema version is 3.

## 0.2.0
- Initial full-screen nine-view dashboard, PowerShell shell integration, Git/GitHub collectors, file monitoring and migration ledger.
