# DEJAVU v0.5.0 — Release Notes

**Native macOS support for Apple Silicon and Intel, preserving Windows.**

## Highlights

- **Runs on macOS (arm64 and x64) and Windows x64.** Linux and Windows ARM64 remain unsupported and fail early with a clear message before loading the CLI/native module graph, creating data or editing profiles. npm `os`/`cpu` are independent allowlists, so Linux is rejected at install while Windows ARM64 may install and is then rejected by the CLI guard.
- **Same local-first product:** existing SQLite schema (version 4), migrations, FTS5 search, WAL mode, CLI commands and dashboard views are unchanged. A Windows database remains compatible.
- **Native macOS shell history import:** Zsh, Bash and Fish history files are parsed as text, redacted and indexed during `init` (and can be skipped with `--skip-history`). Timestamps are labelled `observed` only when the file format recorded them; otherwise file mtime is used and labelled `inferred`. Imported commands are never executed.
- **Opt-in macOS shell hooks:** `dejavu shell enable|disable|pause|resume|status|ingest` installs generated Zsh/Bash/Fish hook files and marker-guarded rc snippets with one-time `.dejavu-backup` files. Hooks write the existing JSONL spool schema to `<dataDir>/shell/captured.jsonl` with capture-time secret redaction, exclusion/opt-out checks and pause support. The helper fails closed unless tracking is explicitly enabled and not paused/shell-integration-disabled, and `disable` removes marker blocks, generated helper/hook files and the empty hooks directory (backups remain); already-loaded shells stop writing immediately. Bash hooks attribute commands to the pre-command working directory and preserve exit status (timestamps are completion-time `observed`; `HISTCONTROL` duplicate/ignored-space entries may be missing or delayed).
- **Optional macOS LaunchAgent:** `dejavu background enable --interval 60` writes `~/Library/LaunchAgents/dev.dejavu.sync.plist` (including only the `PATH` captured from the process running `background enable` and the selected `APPDATA` override in its environment, XML-escaped; scheduled runs execute `sync --all --scheduled` and honor `github.autoSync=false` before GitHub discovery) and loads it for the logged-in user via `launchctl`; `enable` verifies bootstrap and loaded state and reports failure with exit 1 if launchd does not load it (leaving the plist for inspection/removal). `dejavu background disable` unloads, removes the plist and verifies launchd no longer reports the job loaded; `dejavu background status` reports installed/loaded state. It is never installed by `init`, never uses `sudo`/root, and is a no-op text response on Windows.
- **Platform-aware diagnostics:** `dejavu doctor`, `dejavu status`, the TUI Diagnostics view and TUI snapshot expose OS/architecture, active and detected shells, shell integration/collector health, GitHub connection/last sync, permission model (user-only; no root or Full Disk Access) and background service state. GitHub auth is only reported when `gh auth status` succeeds and matches authenticated output (never `@null`); tracking state reports `DISABLED` when hooks are off.
- **Data directory:** `~/Library/Application Support/dejavu` on macOS. `%APPDATA%\dejavu` is unchanged on Windows. `APPDATA` remains an explicit override on every platform for portable setups and tests.
- **Packaging metadata:** `dejavu-terminal` v0.5.0 declares `os: ["win32", "darwin"]` and `cpu: ["x64", "arm64"]`. No new runtime dependencies and no install scripts; `better-sqlite3` uses its bundled N-API prebuilds.

## Upgrade notes

- **Windows users:** no action required. PowerShell module/profile markers, PSReadLine history import, spool checkpoint source `powershell_jsonl`, database path and all existing data remain unchanged.
- **macOS users:** install with `npm install -g dejavu-terminal` on Node.js 22 or newer, then run `dejavu init`. Git and an authenticated `gh` CLI are optional and detected automatically. Existing `gh` authentication is reused; DEJAVU never stores credentials.
- **No schema migration:** schema version stays 4.
- **Rollback:** disabling shell integration removes generated hook/helper files and marker snippets (one-time `.dejavu-backup` files remain); the optional background service is removed with `dejavu background disable`, which reports failure if launchd still holds the job. Already-open shells stop capturing immediately via fail-closed config gating.

## Privacy and permissions

- No terminal output, file contents, tokens, cloud telemetry or AI API requests are collected.
- macOS requires no root/sudo, Full Disk Access, Accessibility or Automation permission.
- Shell hooks are opt-in, marker-guarded, backed up once and reversible. Hooks redact secrets before spool writes and honor exclusions, project opt-outs, pause state and disabled/missing config (fail closed); ingestion redacts again before persistence.
- The LaunchAgent is opt-in and runs as the logged-in user; its plist is a readable XML file that can be inspected or deleted, and forwards only `PATH` and the selected `APPDATA` override rather than the full environment.

## Verification

Run `npm run typecheck`, `npm run build`, and `npm test` locally. CI runs the test suite on Windows x64, macOS arm64 and macOS x64 with Node 22 and 24, and validates the packed npm tarball in a clean prefix with native SQLite plus an installed-CLI Git/backup/restore flow on Windows x64, macOS arm64 and macOS Intel. Tests cover simulated launchctl enable/disable/failure paths, POSIX spool-lock contention/atomic publication, and shell hook helper/script behavior; Fish hook syntax/execution coverage requires `fish` on the runner. Real `launchctl` lifecycle was also validated on macOS arm64 with an isolated home and cleanup.

This branch does not publish to npm, create a git tag or open a release automatically.
