# DEJAVU

**Local-first developer activity intelligence for Windows.**

DEJAVU is your developer memory. It reconstructs, organizes and connects your terminal sessions, projects, Git activity and GitHub pull requests so you can answer: *what was I working on, where did I leave off, and what needs my attention?*

It runs entirely on your machine. No cloud telemetry, no analytics, no AI API, no stored GitHub tokens.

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
dejavu recall [project]        # reconstruct project context
dejavu resume [project]        # safe, explicit resume options
dejavu attention               # prioritized attention center
dejavu git status [path]       # read-only working-tree observation
dejavu branches --stale        # inactive branches (never a delete recommendation)
dejavu prs --attention         # PR attention signals
dejavu contributions           # observed contribution metrics
dejavu search "auth" --type commit
dejavu sessions                # reconstructed sessions
dejavu report --weekly --format markdown
dejavu privacy                 # privacy audit
dejavu cleanup --dry-run       # retention preview
dejavu db stats                # database statistics
dejavu backup                  # WAL-safe backup
dejavu doctor                  # diagnostics
```

See [docs/CLI_REFERENCE.md](docs/CLI_REFERENCE.md) for all commands and options.

## Dashboard

`dejavu` opens a full-screen Ink TUI. Navigation digits `1`–`9` are preserved from v0.2; additional views use `b` (Briefing), `a` (Attention), `c` (Contributions), `v` (Privacy) and `d` (Database). See [docs/TUI_KEYBOARD.md](docs/TUI_KEYBOARD.md).

Views: Overview, Projects, Git, Pull Requests, Timeline, Search, Sessions, Briefing, Attention, Contributions, Privacy, Database, Settings, Diagnostics.

Actual screenshots are in [docs/images](docs/images).

## Privacy

- Terminal **output** is never collected; only command text (redacted) and working directory.
- File contents are never collected; only paths and change types when monitoring is explicitly enabled.
- GitHub tokens are never stored; synchronization uses the `gh` CLI.
- Exclusions, redaction and retention are configurable via `dejavu config`.
- Shell profile changes are marker-guarded, backed up and reversible with `dejavu shell disable`.

Full details: [docs/PRIVACY.md](docs/PRIVACY.md) and `dejavu privacy`.

## Documentation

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
