# Privacy

Run `dejavu privacy` or open the Privacy view (`v`) for a live audit.

## Collected

- Redacted shell command text, working directory and session identifiers
- Shell name, start/end observations
- Project paths and names
- Read-only Git branch, commit, remote and working-tree observations
- File paths and change types **only** when file monitoring is explicitly enabled — never file contents
- GitHub PR, review and CI check metadata through the authenticated `gh` CLI

## Never collected

- Terminal output streams
- File contents
- GitHub authentication tokens
- Cloud telemetry, analytics or AI API requests

## Controls

```powershell
dejavu settings
dejavu config --list
dejavu config --set tracking.fileMonitoring true --yes
dejavu config --set tracking.commandRedaction false --yes
dejavu config --set retention.commandsDays 90
dejavu privacy
dejavu cleanup --dry-run
```

Changes to `tracking.*` require `--yes` because tracking must never be enabled silently. Redaction is applied on import, ingestion and export. Exclusions apply to discovery and file monitoring.

## Shell integration

On Windows, PowerShell profile edits are marker-guarded (`# >>> DEJAVU:START >>>` / `END`), backed up to `<profile>.dejavu-backup`, never duplicated, and reversible with `dejavu shell disable`. Tracking can be paused without uninstalling.

On macOS, shell hooks are opt-in and installed by `dejavu shell enable` (or consented `dejavu init --enable-shell`). Generated Zsh/Bash/Fish hook files live under `<dataDir>/shell/hooks/`; rc file edits use the same `# >>> DEJAVU:START >>>` / `# >>> DEJAVU:END <<<` markers, create a one-time `<rc>.dejavu-backup`, are idempotent, and are removed by `dejavu shell disable` along with the generated helper/hook files (backups remain). The generated Node hook helper fails closed: it writes only when `tracking.enabled` is true, tracking is not paused, shell integration is not disabled, config parses, and `<dataDir>/shell/paused` is absent. It redacts secrets before appending metadata to `<dataDir>/shell/captured.jsonl`, honors configured exclusions and project opt-outs before writing, and stops writing while paused. Already-open shells therefore stop capturing immediately after `shell disable` or config disable. Native history import parses history files as text and never executes commands.

The optional macOS LaunchAgent (`dejavu background enable`) is never installed by `init`; it runs as the logged-in user without root/sudo, Full Disk Access, Accessibility or Automation permission, forwards only the `PATH` captured from the process running `background enable` (not necessarily a login-shell `PATH`) and the selected `APPDATA` data-directory override in its plist environment (no other environment variables or secrets), verifies load/unload state, and is removable with `dejavu background disable`. While installed and loaded, it runs `dejavu sync --all --scheduled` on its interval. If `gh` is authenticated and `github.autoSync` is enabled (the default), those scheduled runs make GitHub API requests to refresh PR, review and CI check metadata without another user invocation. Set `github.autoSync=false` to skip GitHub discovery on scheduled runs; an explicit `dejavu sync --github` still synchronizes GitHub.

## Data boundaries

All data stays under `%APPDATA%\dejavu` on Windows and `~/Library/Application Support/dejavu` on macOS (`APPDATA` can override the location on any platform). The only outbound requests are those you explicitly trigger through `gh`-based GitHub synchronization, including scheduled LaunchAgent `sync --all` runs when you have enabled the optional background service and left `github.autoSync` enabled. Reports and exports are redacted. Restore is validated and requires explicit confirmation.
