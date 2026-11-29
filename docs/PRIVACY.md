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

PowerShell profile edits are marker-guarded (`# >>> DEJAVU:START >>>` / `END`), backed up to `<profile>.dejavu-backup`, never duplicated, and reversible with `dejavu shell disable`. Tracking can be paused without uninstalling.

## Data boundaries

All data stays under `%APPDATA%\dejavu`. The only outbound requests are those you explicitly trigger through `gh`-based GitHub synchronization. Reports and exports are redacted. Restore is validated and requires explicit confirmation.
