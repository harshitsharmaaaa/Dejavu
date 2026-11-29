# DEJAVU Architecture

> **v0.3 note:** This document describes the foundational architecture. The Developer Intelligence Upgrade adds a shared `src/services/` layer between the CLI/TUI and `Store`, migration `003_intelligence.sql`, FTS5 search with a LIKE fallback, WAL-safe backup/restore and five additional service-backed TUI views. See [V0.3_ARCHITECTURE.md](V0.3_ARCHITECTURE.md) for the current design.

## 1. Design principles

1. Local-first: all user data lives on the machine; no mandatory cloud backend.
2. Privacy by default: explicit opt-in capture; redaction; retention; purge; export.
3. No AI required for core value: collection, indexing, event processing, search are pure local computation.
4. Provenance always recorded: source, times, association, confidence, sync status.

## 2. Runtime and language

- TypeScript + Node.js (>= 22 required; local toolchain v24.21.0).
- ESM module system (`"type": "module"`).
- SQLite: `better-sqlite3` ^13 (native, requires Node >= 22, prebuilds) as primary; Node built-in `node:sqlite` evaluated as fallback for environments where native modules fail to build.
- Terminal UI: Ink 8 (ESM, React 19) - chosen after evaluating Ink; prototype pending validation of keyboard nav, resize, scrolling, Windows Terminal compatibility.

## 3. Layered architecture

```
CLI/TUI (presentation)
   -> Query services (read models)
   -> Event store (SQLite: better-sqlite3 / node:sqlite)
   -> Collectors/adapters (history, git, github, shell)
```

## 4. Module map

| Area | Modules |
|---|---|
| CLI | `src/cli/program.ts`, `src/cli/commands/*` |
| TUI | `src/tui/*` (Ink app + views) |
| Core | `src/core/{config,errors,logging,time,ids,secrets,paths,env,events}` |
| Storage | `src/core/db/{database,migrations,store}` |
| Sources | `src/sources/{history,shell,git,github}` |
| GitHub | `src/github/{client,types,mock}` |
| Git | `src/git/client |
| Shell | `src/shell/powershell` |

## 5. Data flow

Collectors normalize raw observations into events; events are upserted idempotently
into the event store; query services read models serve CLI/TUI.

## 6. Collector interfaces

```ts
interface HistoryCollector { import(input: HistoryImportInput): Promise<HistoryImportResult> }
interface ShellCollector {
  startSession?(ctx: SessionContext): void;
  recordCommand(ev: RawCommandEvent): void | Promise<void>;
  stopSession?(sessionId: string): void;
}
interface GitCollector { index(repoPath: string): Promise<GitRepoSnapshot> }
interface GitHubCollector {
  listPRs(opts: ListPRsOpts): Promise<PullRequest[]>;
  getPR(number: number, repo: string): Promise<PullRequest>;
}
```

## 7. Storage internals

- better-sqlite3 synchronous API with transactions.
- Migrations journal + numbered SQL.
- FTS5 available for structured search.

## 8. GitHub integration

- Auth via existing `gh` CLI session (`gh auth status`, `gh pr list`, `gh api`).
- Cross-repo PR discovery mandatory for v1, including fork contributions.
- Incremental sync; pagination (per_page=100); rate-limit handling; stale marking.

## 9. PowerShell integration

- `dejavu shell enable/disable/status`.
- Guarded, idempotent, marker-based profile snippet; preserves existing prompt/key handlers.
- Prospective capture via PSReadLine `AddToHistoryHandler` + prompt hook prototype.
- Historical import via PSReadLine history files; provenance + confidence.

## 10. TUI

- Ink 8 + React 19; keyboard navigation; resize handling; scrollable views; status indicators.

## 11. Errors and logging

- Typed error hierarchy; structured JSON logs; graceful degradation.

## 12. Risks and decisions register

| Decision | Alternatives | Why |
|---|---|---|
| better-sqlite3 primary | node:sqlite, sql.js | better-sqlite3: sync, transactions, FTS5, mature; requires Node>=22 (met). |
| Ink 8 | other TUI frameworks | ESM+React 19 alignment with stack; prototype to validate Windows Terminal behavior. |
| gh CLI primary | raw REST | reuses existing auth; less setup friction; rate-limit handled by gh. |
| Rust v1: no | napi-rs/pkg | no concrete need in v1. |

## 13. Extensibility
- Collector interfaces allow new sources (Windows Terminal OSC 633, conhost) later.
- GitHub client interface allows REST-only later.
- TUI views are independent Ink components.