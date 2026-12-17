# macOS Architecture & Compatibility Audit

Status: implemented in `feat/macos-support` (target release v0.5.0)
Scope: add native macOS (Apple Silicon + Intel) support without regressing the
existing Windows product, storage schema, CLI semantics or TUI.

## 1. Current architecture assessment

DEJAVU v0.4.0 is a local-first, TypeScript/Node.js ESM application (Node.js >= 22):

```
CLI (Commander) / TUI (Ink 8 + React 19)
   -> src/services/*           read models, intelligence, privacy, diagnostics
   -> src/core/db/store.ts     SQLite event store (better-sqlite3, WAL)
   -> collectors               src/sources/* (history, JSONL ingestion)
                               src/git/*      (read-only Git CLI)
                               src/github/*   (gh CLI)
                               src/shell/*    (PowerShell module + spool lock)
```

Key properties already platform-neutral or nearly so:

- **Database schema & migrations**: four additive migrations (`001`–`004`) plus a
  guarded FTS5 schema. All paths are stored as opaque `TEXT`; timestamps are
  normalized to canonical UTC ISO-8601 at the persistence boundary.
- **Intelligence services**: briefing, recall, handoff, lifecycle, attention,
  contributions, search, sessions, privacy, reports, diagnostics are pure
  TypeScript over SQLite. None call shell-specific APIs.
- **Git collector** (`src/git/client.ts`, `intel.ts`, `history.ts`, `worktrees.ts`):
  uses `execFile('git', args, …)` with argument arrays, read-only porcelain and
  bounded timeouts. Runs unchanged on macOS. Detached HEAD is handled in
  `parseStatusPorcelain`; `getCurrentBranch` returns `"HEAD"` on a detached HEAD
  and is normalized by callers to `null` where needed.
- **GitHub collector** (`src/github/client.ts`, `sync.ts`): shells out to `gh`
  and reuses the user's existing `gh auth` session. No tokens are stored. The
  only Windows-ism is the harmless `windowsHide: true` option.
- **TUI**: Ink + React, no native terminal APIs. Only copy strings and shell
  labels are Windows-specific.
- **Discovery** (`src/core/discovery.ts`): filesystem-based, separator-aware.
- **SQLite**: `better-sqlite3` ^13.2.0 is an N-API addon that ships prebuilt
  binaries inside the npm package (`prebuilds/darwin-arm64.node`,
  `prebuilds/darwin-x64.node`, `prebuilds/win32-x64.node`, …) and has **no
  install script**; no compiler or Python is required.

## 2. Windows-specific dependency inventory

| File | Windows assumption | macOS impact | Disposition |
|---|---|---|---|
| `src/core/platform.ts` | Hard-coded `win32`/`x64` allow-list with early exit | CLI/TUI refuse to start | Replace with cross-platform contract (`win32` x64, `darwin` arm64/x64) + capability object |
| `package.json` | `os: ["win32"]`, `cpu: ["x64"]`, Windows-only description/keywords | `npm install` fails with `EBADPLATFORM` | Update `os`/`cpu` metadata; keep package name and repository identity |
| `src/core/paths/paths.ts` | `APPDATA` / `~/AppData/Roaming` only | Data written to wrong path | Platform-default data dir; `APPDATA` remains an override on every OS (tests, portable installs) |
| `src/core/env/detect.ts` | PowerShell probes, `windows-terminal`/`conhost`, Windows shell fallback | Spawns PowerShell, reports wrong shell/terminal | Platform-aware detection: shells (`zsh`/`bash`/`fish`), terminal programs, architecture; PowerShell probed only on Windows |
| `src/core/config/config.ts` | `USERPROFILE`, PowerShell-only descriptions, Windows scan roots | Wrong default roots/help text | Platform default scan roots; neutral descriptions; `USERPROFILE` kept for Windows |
| `src/sources/history.ts` | PSReadLine history paths only | No history import on macOS | Keep `PowerShellHistoryCollector` as Windows implementation; add native Zsh/Bash/Fish collectors under `src/platform/macos` |
| `src/shell/powershell.ts` | PowerShell module + profile patching | Unused; must never be invoked on macOS | Keep as canonical Windows integration, wrapped by the Windows platform adapter |
| `src/shell/spoolLock.ts` | `recoverAbandonedLock` spawns `powershell.exe` | Stale lock could never be recovered on POSIX (30 s timeout) | POSIX atomic hard-link lock publication + serialized stale-lock recovery; Windows keeps `open('wx')` lock and PowerShell file-share probe |
| `src/sources/ingestion.ts` | Imports Windows `getShellPaths`, checkpoint `powershell_jsonl`, session shell `powershell` | Wrong spool/checkpoint/session shell | Route paths/checkpoint source through adapter; session shell derived from record/session id |
| `src/cli/commands/shell.ts` | PowerShell-only commands and messages | `dejavu shell enable` refuses to run | Delegate to active platform adapter; preserve subcommands and flags |
| `src/cli/commands/init.ts` | PowerShell feature detection, history, `--skip-shell` copy | Wrong onboarding output, no history import | Platform-neutral feature detection via adapter; Windows wording preserved on Windows |
| `src/cli/commands/status.ts` | Hard-coded PowerShell lines/checkpoint | Misleading status | Platform-aware environment, active shell, integration, checkpoint source |
| `src/cli/commands/doctor.ts`, `src/services/diagnostics.ts` | Windows OS check, PowerShell check, "AppData\dejavu" hints | False warnings on macOS | Platform-aware diagnostics + new OS/arch/shell/collector/permission/GitHub checks |
| `src/services/syncStatus.ts` | `powershell` collector field | Reports macOS shell tracking unavailable | Keep legacy field for injected tests, add platform-aware shell availability |
| `src/services/privacy.ts`, `privacyControl.ts` | Imports `shell/powershell.js` for paths/status; Windows path hint | Wrong spool path/status | Route through adapter; `ShellStatus` shape kept compatible |
| `src/cli/commands/purge.ts`, `sync.ts` | PowerShell wording | Cosmetic | Neutral wording via adapter labels |
| `src/tui/app.tsx`, `queries.ts`, `AppShell.tsx`, `Settings.tsx`, `Sessions.tsx` | Pause/resume PowerShell; "PowerShell module"; Windows terminal hint | Misleading copy/behavior | Use platform helpers + labels; add OS/arch/shell/collector/permission/GitHub diagnostics |
| `src/cli/commands/privacy.ts` | "Windows directory names" help text | Cosmetic | Neutral help text |
| `.github/workflows/ci.yml` | Windows-only runners | No macOS validation | Add macOS arm64 + Intel matrix jobs, keep Windows matrix, extend packaging E2E |
| `tests/unit/platform.test.ts`, `powershell.test.ts`, `history-import-ids.test.ts` | Windows-only expectations / spawn `powershell.exe` | Fail on macOS | Update contract tests; guard Windows-native execution tests with `win32` and add macOS equivalents |

No Windows behavior is removed: the PowerShell module, PSReadLine import,
profile patching, spool format and Windows data directory are preserved.

## 3. Proposed cross-platform architecture

Avoid a macOS fork of the application. Introduce a narrow platform port while
keeping existing module paths stable (so no imports break and Windows code stays
where it is):

```
src/platform/
  types.ts                  # PlatformAdapter, PlatformCapabilities, PlatformShellIntegration,
                            # PlatformShellPaths, PlatformBackgroundService, DetectedShell
  index.ts                  # getPlatformAdapter() (win32 | darwin) + resetPlatformAdapterForTests()
  windows/
    index.ts                # adapter delegating to src/shell/powershell.ts + PSReadLine
  macos/
    index.ts                # macOS adapter
    system/
      shells.ts             # zsh/bash/fish detection, active shell, terminal app
      background.ts         # optional LaunchAgent generation/install/status/remove
    shell/
      history.ts            # Zsh, Bash, Fish native history parsers + collectors
      hooks.ts              # generated hook helper/scripts + rc patching + pause state
      integration.ts        # enable/disable/pause/resume/status for macOS
```

Shared Git and GitHub collectors stay in `src/git/` and `src/github/` and are
used by both platforms without a platform fork.

Collector contracts:

- `HistoryCollector { import(): Promise<HistoryImportResult> }` — native
  historical shell import (Windows: PSReadLine; macOS: Zsh, Bash, Fish). The
  macOS collector classes implement this interface from `src/sources/types.ts`.
- Prospective shell events use the existing JSONL spool schema
  (`session_start`, `command`, `prompt_at`, `session_end`) consumed by
  `JsonlEventIngestion`; there is no separate collector process or daemon.
- `GitCliClient` / `readGitRepositoryHistory` — shared, read-only two-platform
  Git layer.
- `GhCliGitHubClient` / `syncGitHub` — shared, reuses the user's `gh` session;
  no stored credentials.
- Environment/system metadata is returned by the platform-aware
  `detectEnvironment()` (`DetectedEnvironment` includes `architecture`,
  `shells?: DetectedShell[]`, terminal, data/database paths and Git/GitHub
  availability); macOS shell/terminal probes live in `macos/system/shells.ts`.

`PlatformAdapter` exposes capabilities, shell integration operations, spool
paths/checkpoint source, history collectors, default scan roots, labels and
the optional background service manager. Consumers (CLI, services, TUI) ask
the adapter for capabilities instead of branching on `process.platform`.

Boundary rule: **collectors only read/normalize** → **Store persists** →
**services compute** → **CLI/TUI present**. Platform code never queries
intelligence services and never writes SQLite directly except through the
existing ingestion path.

## 4. macOS collector design

### 4.1 Shell history (historical import)

| Shell | Source | Metadata available | Timestamp policy |
|---|---|---|---|
| Zsh | `$HISTFILE` (when the active login shell is zsh) or `$ZDOTDIR/.zsh_history` or `~/.zsh_history` | command text, timestamp + elapsed via extended history `: <epoch>:<elapsed>;<cmd>`; multiline entries joined | Extended header → `observed`; plain format → file mtime `inferred` |
| Bash | `$HISTFILE` (when the active login shell is bash) or `~/.bash_history` | command text; `#<epoch>` lines emitted when `HISTTIMEFORMAT` is set; `cmdhist` multiline continuations | `#<epoch>` → `observed`; otherwise file mtime `inferred` |
| Fish | `$XDG_DATA_HOME/fish/fish_history` or `~/.local/share/fish/fish_history` | YAML-like `- cmd: …` / `when: <epoch>` blocks; escaped `\n`, `\\` | `when` → `observed`; missing → file mtime `inferred` |

Rules:

- Never execute imported commands. Parsing is pure string processing.
- Commands are redacted (`redactSecrets`) before persistence (same as Windows).
- Deduplicate identical commands within one import; stable ID is derived from
  the full redacted command (existing `historyCommandId` in `src/sources/history.ts`),
  so re-running init is idempotent.
- `HISTFILE` is treated as a shell-local variable: it is honoured for the
  active login shell only, so a zsh `HISTFILE` is never parsed as bash history
  (and vice versa). `ZDOTDIR` and `XDG_DATA_HOME` are resolved relative to the
  user's home directory when not absolute.
- `cwd` and `exit_status` are `NULL` (not recorded by native shell history);
  they are never fabricated.
- `session_id` is `historical:<shell>` and the session's `shell` column records
  the real shell instead of hard-coded `powershell`.
- A missing/unreadable file is skipped gracefully. An empty shell list simply
  imports nothing; init still succeeds.

### 4.2 Prospective capture (opt-in shell hooks)

When the user explicitly opts in (`dejavu shell enable`, or `dejavu init
--enable-shell` with interactive consent), DEJAVU writes a generated Node
helper (`<dataDir>/shell/hooks/dejavu-hook.mjs`) and three small hook scripts
into `<dataDir>/shell/hooks/` (`dejavu.zsh`, `dejavu.bash`, `dejavu.fish`),
then adds one marker-guarded snippet to the corresponding rc file(s):

- Zsh: `$ZDOTDIR/.zshrc` or `~/.zshrc` — `preexec` (command with `$PWD`) and
  `precmd` (exit status via `$?`, `$PWD`) hooks chained with `add-zsh-hook`,
  plus `zshexit` session end; existing hooks are preserved.
- Bash: patches the first existing login startup file of `~/.bash_profile`,
  `~/.bash_login` or `~/.profile` (creating `~/.bash_profile` only when none
  exist), plus `~/.bashrc` for interactive non-login shells — prepends a
  `PROMPT_COMMAND` function that records the most recent history entry (from
  `history 1`) with its history number, `$?` and the pre-command `$PWD`;
  preserves any existing `PROMPT_COMMAND`. The hook script's load guard makes
  sourcing both files safe. Tracking the history number separately from the
  text means repeating an identical command still records a new execution. It
  tracks `_dejavu_last_cwd` at each prompt so command and prompt events are
  attributed to the working directory *before* the command ran (for example
  `cd sub` is recorded at the old cwd, not `sub`). Bash cannot
  observe a start timestamp without a `DEBUG` trap; the recorded time is
  completion time, labelled `observed`. Under `HISTCONTROL` settings that skip
  consecutive duplicates (`ignoredups`/`erasedups`) or leading-space commands
  (`ignorespace`/`ignoreboth`), those commands may be missing or delayed in the
  live hook stream; historical import still reads the saved history file.
- Fish: `$XDG_CONFIG_HOME/fish/config.fish` or `~/.config/fish/config.fish` —
  `fish_preexec` (command) and `fish_postexec` (exit status, cwd) events plus
  `fish_exit` session end.

Hook scripts invoke the short-lived Node helper synchronously with arguments
via environment variables, suppressing output and ignoring failures (`|| true`)
so the interactive shell is never broken if `node` is missing or the helper
errors. The helper reads the authoritative `config.json` and
appends records using the **existing JSONL spool schema** (`session_start`,
`command`, `prompt_at`, `session_end`) written to
`<dataDir>/shell/captured.jsonl` (mode `0600`, directory `0700`):

- A pause file (`<dataDir>/shell/paused`) or `tracking.paused` in config stops
  writes; the shell scripts check the pause file and the Node helper re-checks
  the pause file and config on every event. The helper **fails closed**: it
  writes only when `tracking.enabled === true`, `tracking.paused !== true`,
  `tracking.shellIntegration !== false`, the pause file is absent, and
  `config.json` parses successfully. Missing or corrupt config produces no
  writes, so disabling tracking stops already-loaded shell sessions
  immediately.
- The Node helper embeds the same secret-token pattern family as
  `src/core/secrets/redaction.ts` and masks matches with `[REDACTED]` before
  any line reaches disk; ingestion redacts again before SQLite. This avoids
  fragile shell regex/JSON escaping across Zsh, Bash and Fish.
- The helper also checks configured `exclusions` and `optedOutProjects`
  against the current working directory before writing command/prompt events.
  Ingestion applies the same suppression check and redaction again before
  persistence. Spool scrubbing (`addExclusion`, `privacy opt-out`,
  `dejavu purge`) uses the shared spool lock and works on the same file.
- POSIX spool locking publishes the complete lock token atomically by writing
  a private temporary file (`0600`) in the same directory and hard-linking it
  into place; `link` fails with `EEXIST` on contention, so no reader observes
  an empty/partial PID file. Stale-lock reclamation is serialized with a
  short-lived `${lock}.recover` mutex that re-checks staleness while held, so
  racing processes cannot unlink a freshly acquired live lock. Locks with an
  exited owner PID are stale; empty/malformed locks get a 2-second grace
  period. Release verifies the exact token before unlinking. Windows keeps
  the original `open('wx')` lock and PowerShell file-share recovery path.
- `dejavu shell disable` removes the marker block without adding blank lines
  (newline-terminated rc files round-trip exactly; a non-newline-terminated
  profile keeps a trailing newline and a profile created from scratch remains
  as an empty file), deletes the generated
  helper and hook scripts, removes `<dataDir>/shell/hooks` when empty, and sets
  `tracking.enabled=false` / `tracking.shellIntegration=false`; one-time
  `<rc>.dejavu-backup` files remain. Already-loaded shells stop writing
  because the helper is gone and fail-closed config gating rejects events.
  `dejavu shell status` reports patched rc files and no files installed. No
  background daemon or root access is involved.

### 4.3 System metadata & environment

`detectEnvironment()` reports `process.platform`/`process.arch`, OS release,
active login shell (`$SHELL` basename with `zsh` fallback), detected shells
(`zsh`, `bash`, `fish` via `macos/system/shells.ts`: executable path, cached
`--version` line, availability, active flag and existing history files),
terminal program (`TERM_PROGRAM`: Apple Terminal, iTerm2, WezTerm, VS Code,
Ghostty, kitty, Warp, Hyper, Alacritty; fallback `TERM`), data dir and database
path. Version probes use bounded, read-only `spawnSync` calls (1.2 s timeout,
64 KiB buffer) and never import or execute history. PowerShell probes are
skipped entirely on macOS (fields report `false`/empty profile paths for shape
compatibility). Diagnostics and the TUI snapshot derive OS/architecture,
shells, collector health, GitHub state, permission model and background state
from the adapter plus this environment snapshot.

## 5. Shell integration strategy

- One adapter API: `getStatus`, `enable`, `disable`, `pause`, `resume`,
  `isAvailable`, plus spool paths and checkpoint source.
- Windows: unchanged PowerShell module, PSReadLine handler, profile markers
  and module file.
- macOS: generated hook files + marker-guarded rc snippets:
  `# >>> DEJAVU:START >>>` / `# >>> DEJAVU:END <<<`, one-time
  `<rc>.dejavu-backup`, idempotent enable, clean removal on disable.
- Optional LaunchAgent (`dejavu background enable|disable|status`): not
  installed by default and never during `init`. `enable` writes
  `~/Library/LaunchAgents/dev.dejavu.sync.plist` (interval, absolute node and
  CLI paths, log path, and an `EnvironmentVariables` dictionary containing
  only the `PATH` captured from the process running `background enable`
  (not necessarily a login-shell `PATH`), XML-escaped; no other environment
  variables or secrets are copied), loads it with `launchctl bootstrap
  gui/<uid>` and **never uses sudo/root**. `enable` verifies both the
  `launchctl bootstrap` result and that launchd reports the job loaded; on
  failure it returns `ok: false`, prints the launchctl error, exits non-zero
  and leaves the plist in place for inspection/manual load/removal. `disable`
  boots it out (including a stray loaded job whose plist was removed
  manually), removes the plist, and verifies launchd no longer reports the job
  loaded; if it is still loaded it reports failure with the target to unload
  manually. `status` reports installed/loaded/interval state. The plist is a
  plain file the user can inspect or delete; failures are reported honestly
  without crashing.
- Permissions: no Full Disk Access, no Accessibility, no Automation, no
  Administrator prompts. Only the user's own home directory and the files the
  user explicitly opts into are read.

## 6. SQLite compatibility considerations

- **Same schema**: migrations `001`–`004`, FTS5 virtual tables/triggers and WAL
  mode are unchanged. No separate macOS schema; a database copied between
  platforms opens intact (paths remain opaque text; timestamps are UTC).
- **Migrations**: `runMigrations` stays transactional and idempotent;
  `normalizeExistingTimestamps` and `ensureColumn` are portable SQL.
- **better-sqlite3**: v13.2.0 ships N-API prebuilds for `darwin-arm64` and
  `darwin-x64` inside the package and declares `gypfile: false` with no install
  script. Verified locally: SQLite 3.54.1 with FTS5 on darwin-arm64 Node 26.
- **FTS5 fallback**: `ensureSearchIndexes` already degrades to parameterized
  LIKE queries if FTS5 or trigger creation fails.
- **Paths & case**: Windows path matching lowercases and normalizes separators.
  macOS default APFS is case-insensitive, so existing matching works; on a
  case-sensitive APFS volume matching remains conservative (lowercased key) —
  documented limitation, no schema change.
- **File locking/WAL**: WAL works on macOS local filesystems; the POSIX spool
  lock uses atomic hard-link publication (`0600`) and serialized stale-owner
  recovery without PowerShell (Windows path unchanged). File modes: database
  directory inherits umask; spool lock and captured spool `0600`, hook
  directory `0700`.

## 7. Native dependency and packaging strategy

- `package.json`: `os: ["win32", "darwin"]`, `cpu: ["x64", "arm64"]` (runtime
  guard still rejects unsupported pairs such as `win32/arm64`). Package name
  `dejavu-terminal`, bin `dejavu`, repository/homepage identity unchanged.
  npm treats `os` and `cpu` as independent allowlists, so metadata cannot allow
  `win32/x64` while excluding only `win32/arm64`; Linux fails at install with
  `EBADPLATFORM`, while Windows ARM64 may install and is rejected by the early
  runtime guard before any CLI/native module graph, profile, database or data
  directory work.
- The early guard runs before the dynamic CLI import, so unsupported hosts exit
  with a clear message without loading `better-sqlite3` or touching disk.
- No new runtime dependencies. No install scripts. `better-sqlite3` remains
  the only native dependency and resolves its prebuilt binary by
  `process.platform`/`process.arch`.
- Apple Silicon vs Intel: both prebuilds are inside the npm tarball, so no
  Rosetta, Xcode Command Line Tools, Python or node-gyp is required.
- Node.js: engines `>=22` (CI covers 22 and 24 locally/CI; local hardware ran
  Node 26).
- `npm pack` contains `dist`, `docs`, `README.md`, `CHANGELOG.md`, `LICENSE`;
  no `src/` or tests. E2E validation installs the packed tarball into a fresh
  prefix with a fresh cache, constructs a real SQLite database, runs the CLI
  against an isolated data directory and verifies `doctor`, `init`, `briefing`,
  `recall`, `search`, `status`, backup/restore and Git E2E.
- CI: existing `windows-latest` job stays; add `macos-15` (arm64) and
  `macos-15-intel` (x64) jobs on Node 22/24, plus packaging/E2E for Windows
  x64 and macOS Intel and packaging/E2E steps on the macOS arm64 Node 22 test
  job (clean-prefix tarball install, native SQLite check, installed
  CLI/Git/backup/restore flow). Running arm64 packaging inside the acquired
  arm64 test runner avoids a separate arm64 job queue during hosted-runner
  capacity constraints. A release job publishes nothing automatically. Real `launchctl` lifecycle is covered by an injected
  launchctl runner in CI; fish hook syntax tests run only when `fish` is
  installed on the runner.

## 8. Privacy and permission model

- No terminal output, no environment dumps, no credentials, no tokens, no
  file contents, no arbitrary command execution; historical commands are only
  parsed as text.
- Redaction at capture (shell hooks) and again before SQLite persistence,
  export and display; existing regression corpus extended to cover POSIX
  quoting/paths.
- Exclusions and per-project opt-outs are honored by the macOS hook helper
  before spool writes, by Git discovery/indexing, by ingestion and by spool
  scrubbing; `privacy forget` and `purge` remain explicit and
  confirmation-gated.
- Shell profiles are only modified after explicit consent (`--enable-shell` or
  interactive yes); every edit is marker-guarded, backed up once (`0600`) and
  reversible. Hook capture fails closed when tracking is disabled, paused,
  shell integration is off, config is missing/invalid, or the pause file
  exists; `dejavu shell disable` also removes generated helper/hook files.
- LaunchAgent is opt-in, runs as the logged-in user, has no root privileges,
  forwards only `PATH` and the selected `APPDATA` override (not the full
  environment), verifies load/unload state,
  and is removed by `dejavu background disable`.
- No silent telemetry, no network calls except `gh` commands the existing
  GitHub collector already makes. GitHub credentials remain solely in `gh`'s
  own store (macOS Keychain); DEJAVU never reads or writes them.
- Data lives under `~/Library/Application Support/dejavu` on macOS (or
  `APPDATA` when explicitly set); files are user-owned.

## 9. Testing strategy

- Unit: platform contract (`win32/x64`, `darwin/arm64`, `darwin/x64`, rejects
  linux/win32-arm64), path defaults per platform, shell detection parsing,
  Zsh/Bash/Fish history parsers/collectors (extended headers, multiline,
  `#epoch`, fish `when`/escapes, invalid/huge timestamps, CRLF, malformed
  blanks, redaction, dedupe, large duplicated input, missing files), hook
  generation, exact rc patch/unpatch round-trip/idempotency, clean removal of
  generated files, fail-closed helper behavior when disabled/config missing,
  hook helper capture-time redaction/exclusions/pause, interactive Bash
  pre-command cwd and zsh end-to-end execution, LaunchAgent plist
  generation/PATH-and-APPDATA XML escaping/remove, injected failure paths for
  bootstrap and still-loaded disable, POSIX spool lock recovery and
  multi-process contention/atomic publication, GitHub auth status parsing
  (`@null` regression), shell availability helpers.
- Integration: JSONL ingestion with `shell: 'zsh'` etc., init on macOS with
  isolated `HOME` importing shell histories, privacy exclusions/opt-out/scrub
  on POSIX paths, doctor/status output cross-platform, database migrations.
- CLI: command surface unchanged; new optional `background` command; run built
  CLI end-to-end in isolated data dir.
- TUI: existing snapshot/render tests plus platform diagnostics fields.
- Static: `npm run typecheck`, `npm run build`, `vitest run`.
- Packaging: `npm pack` + clean-prefix install + installed CLI/Git/backup/
  restore/native SQLite E2E on macOS arm64/x64 and Windows x64 (macOS arm64
  also validated locally during audit; Windows and Intel via CI).
- CI matrix: Windows x64, macOS arm64, macOS x64; Node 22 & 24. Windows-only
  spawning tests remain active on Windows and are explicitly skipped on POSIX;
  POSIX shell hook tests run with available shells (zsh/bash present on macOS
  runners, fish when installed). Fish hook script syntax/execution requires
  `fish` to be installed; parser/unit tests run everywhere.
- Real `launchctl` enable/status/disable lifecycle was validated manually on
  macOS arm64 with an isolated `HOME` and cleanup; CI uses injected-runner
  tests so it does not depend on a GUI launchd domain on hosted runners.
  Unsupported-platform guard was probed by overriding `process.platform`/arch
  in Node against the built CLI (Linux and win32/arm64 exited 1 without
  creating data); actual Windows/Intel execution remains CI-only.
- Note: the repository has no ESLint/Prettier configuration; adding a
  formatter would create a repo-wide unrelated diff. Typecheck, build, tests
  and packaging checks are the enforced pipeline for this change.

## 10. Migration, backward-compatibility and release strategy

- **Schema**: no migration needed; schema version stays 4. Existing v0.4
  Windows databases open unchanged, including ingestion checkpoints
  (`powershell_jsonl`).
- **Windows database path**: unchanged (`%APPDATA%\dejavu\data\dejavu.db`).
- **macOS path**: `~/Library/Application Support/dejavu/data/dejavu.db`.
- **Config**: existing `config.json` keys unchanged. `exclusions` patterns work
  with POSIX paths. `tracking.shellIntegration` description generalized.
- **Checkpoint source**: Windows keeps `powershell_jsonl`; macOS uses
  `macos_shell_jsonl` (status/diagnostics pick the active adapter's source).
- **Version**: minor bump to **0.5.0** (new platform support, additive command
  `background`, no breaking schema/CLI changes). Update CHANGELOG, README,
  docs. No publish/tag without explicit authorization.
- **Rollback**: reverting to v0.4 on Windows keeps all data readable; macOS
  data directory is new. Shell integration disable removes profile snippets
  and generated hook/helper files (`<rc>.dejavu-backup` files remain); already
  loaded shells stop writing immediately via fail-closed config gating, and
  `background disable` unloads/removes the plist (reporting failure if launchd
  still holds the job).
- **Risks**: shell rc edge cases (custom `ZDOTDIR`, bash login vs interactive
  rc), multiline bash history heuristics, fish not installed by default on
  macOS (history files still imported when present), case-sensitive APFS path
  matching, Intel runner availability in hosted CI. Each has a documented
  fallback and no blocking impact on basic functionality.
