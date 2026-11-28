# DEJAVU (v0.2.0)

**DEJAVU** is a local-first developer activity intelligence system for Windows.

It continuously tracks and correlates *what you worked on*, *where you worked*, and *what happened* across your terminal, Git repositories, pull requests, and files — answering questions like *"What was I working on yesterday?"* without digging through raw logs.

---

## See Dejavu in Action

Dejavu is a full-screen terminal workspace for understanding your local development history, repositories, pull requests, and activity signals.

### Dashboard

The overview brings repository and Git metrics, tracking state, and recent activity into one screen.

![Dejavu Dashboard](docs/images/dashboard.png)

### Repository Overview

Browse discovered repositories, current branches, recent activity, commit counts, and indexing status.

![Dejavu Repository Overview](docs/images/repository-overview.png)

### Pull Requests and CI

Review pull-request state, review status, CI checks, and update recency across repositories.

![Dejavu Pull Requests](docs/images/pull-requests.png)

### Activity Timeline

Trace terminal, Git, GitHub, and file activity chronologically from the local activity index.

![Dejavu Activity Timeline](docs/images/activity-timeline.png)

### Detailed View

Inspect an individual pull request with its repository, review, checks, branches, URL, and synchronization details.

![Dejavu Detailed View](docs/images/repository-details.png)

### Local-First Diagnostics

The read-only diagnostics view makes storage, tracking, synchronization, and data-integrity state easy to verify.

![Dejavu Diagnostics](docs/images/diagnostics.png)

---

## 🚀 Quick Start Walkthrough

```powershell
# 1. Install globally (npm package: dejavu-terminal, binary: dejavu)
npm install -g dejavu-terminal@latest

# 2. Run initial onboarding and discovery
dejavu init

# 3. Open the interactive developer dashboard
dejavu

# 4. Explore activity intelligence
dejavu projects
dejavu prs --failed-checks
dejavu timeline
dejavu today
dejavu summary
```

---

## ⚡ Core Capabilities

- **Complete Developer History** — Imports past PSReadLine history (both PowerShell 7 and Windows PowerShell 5.1), indexes Git repos, and pulls cross-repository GitHub pull requests.
- **Reliable Continuous Terminal Tracking** — Captures commands, timestamps, working directories, exit statuses, and session identities into a local spool (`captured.jsonl`) with transactional SQLite ingestion and persistent checkpoints.
- **GitHub Intelligence** — Discovers PRs across repositories, synchronizes formal reviews (approvals, changes requested), CI check runs (passing, failing, pending), and handles API rate limits gracefully with exponential backoff.
- **Filesystem Change Tracking** — Monitors approved project roots for file creation, modification, deletion, and bursts with automatic exclusion of build artifacts, `.git`, `node_modules`, and `.env` credentials.
- **Interactive TUI Dashboard** — Built with Ink 8 and React 19 featuring Overview, Projects, Git, Pull Requests, Timeline, Search, Sessions, and Settings with real-time stats and keyboard navigation.
- **Strictly Local-First & Private** — All data is stored in a local SQLite database (`%APPDATA%\dejavu\data\dejavu.db`). No cloud telemetry, no code uploads, no secret tracking, automatic token redaction, pause/resume controls, and complete purge/export support.

---

## 🖥️ Interactive Dashboard

Running `dejavu` with no arguments opens a full-screen terminal application (alternate screen buffer). It fills the entire Windows Terminal viewport and adapts to resizing:

- **Wide (140+ columns)** — full sidebar, four metric cards per row, split panels, full tables.
- **Medium (100–139)** — full sidebar, two-column content, compact metadata.
- **Narrow (80–99)** — compact sidebar, single-column panels, condensed tables.
- **Very narrow (<80)** — compact navigation strip and a resize hint.

Keyboard controls (also available in the in-app `?` help overlay and status bar):

| Key | Action |
| --- | --- |
| `1`–`9` | Switch section (Overview, Projects, Git, Pull Requests, Timeline, Search, Sessions, Settings, Diagnostics) |
| `↑` / `↓` | Move selection |
| `←` / `→` | Cycle filter tabs |
| `PgUp` / `PgDn` | Page through lists |
| `Home` / `End` | First / last row |
| `Enter` | Inspect selected item |
| `Esc` | Back / close overlay / leave search input |
| `/` | Focus the inline filter or search input |
| `F` | Cycle quick filter (Pull Requests) |
| `S` | Cycle sort order (Pull Requests) |
| `R` | Refresh from the local database |
| `P` | Pause / resume tracking (requires confirmation) |
| `?` | Help overlay |
| `Q` or `Ctrl+C` | Exit and restore the terminal |

The dashboard reads only from the local SQLite store. Test-generated repositories are detected and excluded from the user-facing Projects view (they remain in storage and are reported in Diagnostics). Unknown, stale and zero values are labelled distinctly.

---

## 🛠️ Command Reference

### Onboarding & Diagnostics
- `dejavu` — Launch the interactive TUI dashboard.
- `dejavu init` — Run complete onboarding and historical discovery.
  - `--non-interactive` — Execute without interactive prompts using safe defaults.
  - `--scan-root <paths...>` — Specify development root paths to discover repositories.
  - `--enable-shell` — Explicitly enable PowerShell tracking during init.
  - `--skip-github` — Skip GitHub PR and check synchronization.
  - `--skip-history` — Skip PSReadLine command history import.
  - `--skip-shell` — Do not install PowerShell shell integration.
- `dejavu status` — View overall system, tracking, database, and spool status.
- `dejavu doctor` — Run diagnostics on Node.js, Windows, PowerShell profiles, SQLite integrity, Git, and GitHub CLI.

### Projects & Git Intelligence
- `dejavu projects [--all] [--search <query>]` — List indexed development projects.
- `dejavu project <name>` — Show detail and recent events for a specific project.
- `dejavu git` — Show cross-project Git overview.
- `dejavu branches [--all]` — List observed branches across repositories.
- `dejavu commits [--last <days>] [--project <name>]` — Inspect commit history.
- `dejavu activity` — View cross-repository Git events.

### GitHub Intelligence
- `dejavu prs` — List pull requests.
  - `--open`, `--closed`, `--merged`, `--all` — State filters.
  - `--failed-checks` — Show only PRs with failing CI checks.
  - `--awaiting-review` — Show PRs requiring review.
- `dejavu pr <number>` — Show PR details including reviews and check statuses.

### Timeline & Summaries
- `dejavu timeline` — View chronological development activity across all sources.
  - `--project <name>`, `--branch <name>`, `--type <type>`, `--from <date>`, `--to <date>`, `--session <id>`, `--pr <number>`.
- `dejavu today` — Summary of development activity today.
- `dejavu week` — Summary of current week's activity.
- `dejavu summary [--weekly]` — Consolidated activity report.
- `dejavu search "<query>"` — Search local developer activity history.

### Continuous Tracking & Synchronization
- `dejavu shell enable` — Install continuous tracking module into PowerShell profiles.
- `dejavu shell disable` — Remove tracking integration and restore profile backups.
- `dejavu shell pause` — Pause tracking without uninstalling the module.
- `dejavu shell resume` — Resume tracking.
- `dejavu shell status` — Display current shell hook and capture status.
- `dejavu shell ingest` — Manually trigger spool ingestion into SQLite.
- `dejavu sync` — Synchronize all sources (`--all`, `--github`, `--git`, `--ingest`).

### Data Governance
- `dejavu export [--output <path>]` — Export local database to a JSON snapshot.
- `dejavu purge [--days <N>]` — Purge records older than N days or purge all records.

---

## 🔒 Security & Privacy

1. **Local-first**: Data remains on `%APPDATA%\dejavu\`. No third-party servers.
2. **Redaction**: GitHub tokens (`ghp_...`), AWS keys, private tokens, and password arguments (`-p <secret>`) are redacted before database writes.
3. **Exclusions**: `.git`, `node_modules`, build output (`dist`, `build`, `out`), `.env`, and credential files are automatically ignored by watchers and scanners.
4. **Read-only Git Operations**: DEJAVU will never push, commit, merge, or change your Git branches.
5. **Reversible Profiles**: Modifying PowerShell profiles creates a `.dejavu-backup` file, and `dejavu shell disable` cleanly removes the marker blocks.

---

## 💻 System Requirements

- **Platform**: Windows 10 or Windows 11.
- **Node.js**: >= 22.0.0 (uses ES Modules and better-sqlite3 native driver).
- **PowerShell**: PowerShell 7 (`pwsh`) recommended, Windows PowerShell 5.1 supported.
- **Optional Tools**:
  - `git` for repository indexing.
  - `gh` (GitHub CLI) authenticated via `gh auth login` for PR and CI check sync.

---

## 📄 License

MIT License.
