# DEJAVU

**DEJAVU** is a local-first developer activity intelligence system for Windows.

It remembers *what you worked on*, *where you worked*, and *what happened* across your
terminal, Git, and GitHub — so you can ask "What was I working on yesterday?" without
staring at raw history files.

## Why DEJAVU exists

Developers generate enormous amounts of context every day: terminal commands, branches,
commits, PRs, CI failures, reviews. Most of it is ephemeral. DEJAVU reconstructs that
activity into a coherent, searchable development history.

It is not a chatbot. The collection, indexing, event processing, and search run locally,
without any AI API. AI can be added later as an optional layer.

## Core capabilities

- **Developer history** — reconstruct past activity from terminal history, Git metadata, and GitHub.
- **Continuous terminal tracking** — prospectively capture commands, working directories, exit statuses, sessions.
- **Git intelligence** — repositories, branches, commits, working-tree state, branch activity.
- **GitHub intelligence** — cross-repository PRs, reviews, CI checks, merge state.
- **Developer intelligence** — timelines, summaries, daily/weekly reports, global search.

## Installation

```powershell
npm install -g dejavu-terminal@latest
dejavu init
dejavu
```

The npm package is named [`dejavu-terminal`](https://www.npmjs.com/package/dejavu-terminal) to avoid naming conflicts; the executable is **`dejavu`**.

## First-run setup

`dejavu init` runs a 7-step onboarding: environment detection, PSReadLine history discovery,
project scanning, Git indexing, GitHub auth check, PR discovery, and local database build.

## Supported Windows environment

- Windows 10/11, PowerShell 7 (primary) and Windows PowerShell 5.1 (secondary).
- Windows Terminal recommended; ANSI/VT support required by the TUI.
- Git CLI required for repository intelligence; GitHub CLI (`gh`) for GitHub integration.

## Command reference

- `dejavu` — interactive TUI dashboard
- `dejavu init` — onboarding
- `dejavu projects [--all] [--search <q>]`, `dejavu project <name>`
- `dejavu git`, `dejavu git branches [--all]`, `dejavu git commits [--last <n>d]`, `dejavu git activity`
- `dejavu prs [--all|--open|--merged|--closed|--failed-checks|--awaiting-review]`, `dejavu pr <number>`
- `dejavu timeline [--from] [--to] [--project] [--branch] [--type] [--session] [--pr]`
- `dejavu today`, `dejavu week`, `dejavu summary [--weekly]`
- `dejavu search "<query>"`
- `dejavu shell enable|disable|status`
- `dejavu export`, `dejavu purge`

## GitHub integration

Uses existing `gh` CLI authentication. Cross-repository PR discovery is supported from v1,
including fork-based contributions. Missing auth degrades gracefully to local-only features.

## PowerShell integration

`dejavu shell enable` installs a guarded, idempotent integration. Historical import from
PSReadLine history is always available; prospective tracking captures commands with working
directory and exit status where the shell integration supports it.

## Privacy and security

Local-first storage; no mandatory cloud backend; no terminal output recording by default;
secret redaction; `.env` exclusion; user-controlled retention/pause/resume/export/purge.

## Configuration and troubleshooting

See `docs/` for full architecture, database schema, security, and the project plan.

## Contributing

See `CONTRIBUTING.md` (planned).

## License

MIT (to be finalized).