# DEJAVU - Project Plan

## 1. Product requirements

### 1.1 Purpose
Local-first developer activity intelligence for Windows. Reconstruct, store, and query
development history across terminal, Git, and GitHub.

### 1.2 Required capabilities
- Developer history (projects, repos, branches, commits, PRs, checks, reviews).
- Continuous terminal tracking (commands, cwd, timestamps, exit status, sessions, git/file events).
- Git and GitHub intelligence.
- Developer activity intelligence (timelines, summaries, reports, search, insights).

Positioning constraint: not another AI chatbot; core collection/indexing/search must work without AI API.

## 2. Architecture

### 2.1 Overview
Layered: CLI/TUI -> query services -> event store (SQLite) -> collectors/adapters.

### 2.2 Module responsibilities
CLI, TUI, core (config/errors/logging/time/ids/secrets/paths/env/events), storage (db), sources (history/shell/git/github), github client, git client, shell integration.

### 2.3 Data flow
Collectors normalize -> events upsert idempotently -> query services -> CLI/TUI.

### 2.4 Collector interfaces
HistoryCollector, ShellCollector, GitCollector, GitHubCollector (+ code sketch).

### 2.5 CLI command architecture
Commander-based; one module per command; shared flags; exit codes.

### 2.6 Storage architecture
SQLite via better-sqlite3 (Node>=22) / node:sqlite fallback; migrations; FTS5.

### 2.7 GitHub integration architecture
gh CLI primary; cross-repo mandatory; incremental sync; pagination; rate limits; stale marking.

### 2.8 PowerShell integration architecture
enable/disable/status; guarded idempotent profile snippet; PSReadLine AddToHistoryHandler + prompt hook prototype; historical import; PS7 + 5.1 validation.

## 3. Database design
See `docs/DATABASE_SCHEMA.md` for full tables. Summary: projects, repositories, sessions,
terminal_commands, activity_events, branch_observations, commits, pull_requests, reviews,
check_runs, sync_metadata, user_config.

## 4. Command specification
`dejavu` (TUI), `init`, `projects`, `project`, `git`, `git branches`, `git commits`,
`git activity`, `prs`, `pr`, `timeline`, `today`, `week`, `summary`, `search`, `shell`,
`export`, `purge`. Flags and error handling as specified.

## 5. Initialization flow
7 steps: env detection, PSReadLine history, project scan, git indexing, gh auth, PR discovery, DB build.

## 6. Tracking strategy
Historical vs prospective; provenance/confidence; no fabrication.

## 7. npm distribution
Package `dejavu-terminal`; bin `dejavu`; not published here.

## 8. Privacy and threat model
See `docs/SECURITY.md`.

## 9. Implementation phases
0 Foundation, 1 Local discovery, 2 GitHub, 3 Core CLI, 4 Tracking, 5 TUI, 6 Hardening.

## 10. Risks and technical decisions
Register with alternatives considered.

---
## Appendix: decision log
- Package name final: `dejavu-terminal` (verified available; dejavu/dejavu-cli/dejavu-dev taken).
- Runtime: Node >= 22, ESM, TypeScript, better-sqlite3 primary (Node>=22), node:sqlite fallback evaluated.
- TUI: Ink 8 + React 19 (ESM-aligned); prototype pending.
- GitHub: cross-repo mandatory from v1 via gh CLI.
- PowerShell: 7 primary + 5.1 secondary; AddToHistoryHandler + prompt hook prototype.