# Changelog

All notable changes are documented here. v0.3 is the Developer Intelligence Upgrade.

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
