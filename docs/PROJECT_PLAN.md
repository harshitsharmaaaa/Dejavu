# DEJAVU - Project Plan & Milestone Status

> **v0.3 note:** This roadmap reflects v0.2. The current plan, phase acceptance criteria and audit are in [V0.3_PLAN.md](V0.3_PLAN.md).

## 1. Product Requirements & Vision

Local-first developer activity intelligence system for Windows. Reconstruct, store, and query development history across terminal, Git, GitHub, and local filesystem without requiring external AI APIs or cloud infrastructure.

---

## 2. Milestone Roadmap

### Phase 0: Foundation & Storage Architecture [COMPLETED]
- [x] Node.js >= 22 + TypeScript ESM project scaffolding.
- [x] SQLite persistence via `better-sqlite3` with numbered migrations (`_migrations` journal table).
- [x] Embedded migrations fallback to guarantee runtime execution regardless of working directory.
- [x] Core modules for config, paths, ids, time, errors, and secret redaction.

### Phase 1: Local Discovery & Git Indexing [COMPLETED]
- [x] Environment detection (`detectEnvironment`) supporting Windows version, Node, npm, PowerShell (pwsh/ps5.1), Git, GitHub CLI.
- [x] Project and Git repository scanner with exclusion sets and depth bounding.
- [x] Read-only Git client indexing local/remote branches, commit logs, author details, and remote origin URLs.
- [x] Historical PSReadLine history import supporting both PowerShell 7 (`ConsoleHost_history.txt`) and Windows PowerShell 5.1 (`history.txt`).

### Phase 2: Continuous Terminal Tracking & JSONL Ingestion [COMPLETED]
- [x] PowerShell integration module (`DejavuShell.psm1`) with unique process session IDs, `AddToHistoryHandler`, and prompt hook.
- [x] Working directory and `$LASTEXITCODE` / `$?` capture.
- [x] Idempotent profile patching with automatic `.dejavu-backup` backups.
- [x] Pause and resume support (`dejavu shell pause`, `dejavu shell resume`) with file flags and config toggles.
- [x] Reliable JSONL event ingestion (`JsonlEventIngestion`):
  - Ingestion checkpoints in SQLite tracking byte offsets and line counts.
  - Partial trailing line detection and deferred processing.
  - Invalidation/corruption recovery without skipping valid lines.
  - Truncation/rotation detection and safe offset reset.
  - Session lifecycle tracking (session_start, command, prompt_at, session_end).
  - Project and repository association by working directory.
  - Token and secret redaction prior to SQLite persistence.

### Phase 3: Complete GitHub Intelligence [COMPLETED]
- [x] Cross-repository pull request discovery via `gh` CLI.
- [x] Review synchronization: review ID, author, state (Approved, Changes Requested, Commented), submitted timestamp.
- [x] CI check-run synchronization: check name, status, conclusion (failure, success, in_progress), accurate failed and pending checks calculation.
- [x] Rate limit awareness, retry with exponential backoff on transient errors, and graceful degradation without data loss.
- [x] Activity events generated for reviews and failing checks.

### Phase 4: Filesystem Change Monitoring [COMPLETED]
- [x] Windows-compatible recursive directory watcher (`ProjectFileWatcher`).
- [x] Event coalescing and burst debouncing to avoid database flooding.
- [x] Automatic exclusions for `.git`, `node_modules`, build outputs (`dist`, `build`), `.env`, and secret files.
- [x] Metadata-only persistence in `file_events` and `activity_events`.

### Phase 5: Onboarding & Initialization Overhaul [COMPLETED]
- [x] 10-step `dejavu init` onboarding flow:
  1. Environment detection.
  2. Permission and privacy explanation.
  3. Local database initialization and integrity check.
  4. Historical PowerShell history import.
  5. Project discovery.
  6. Git repository indexing.
  7. GitHub connection and sync.
  8. Continuous tracking setup.
  9. Developer activity index build.
  10. Final initialization summary report.
- [x] Non-interactive mode (`dejavu init --non-interactive`).
- [x] Idempotent re-initialization preserving user settings and avoiding duplicated records.

### Phase 6: CLI & TUI Dashboard [COMPLETED]
- [x] CLI commands: `dejavu`, `init`, `status`, `doctor`, `projects`, `project`, `git`, `branches`, `commits`, `activity`, `prs`, `pr`, `timeline`, `today`, `week`, `summary`, `search`, `shell`, `sync`, `export`, `purge`.
- [x] Ink 8 + React 19 TUI dashboard:
  - Views: Overview, Projects, Git, PRs, Timeline, Search, Sessions, Settings.
  - Interactive search, PR filter toggles, live tracking status, pause/resume hotkey ('P'), scrollable views.
- [x] Packaging readiness: `dejavu-terminal` package validated via `npm pack --dry-run`.
