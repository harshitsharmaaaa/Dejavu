# Troubleshooting

Start with:

```powershell
dejavu doctor
```

It reports `healthy`, `warning`, `error`, `not-configured` or `unknown` for each check and includes a secret-leak check. An `unknown` status means the check was not actually performed; it is never reported as success.

### Why one PR shows several review entries

GitHub returns one review object per review submission, including `COMMENTED` reviews. These are distinct activities with distinct GitHub review IDs; DEJAVU persists them under their real IDs and does not merge them. The Timeline shows the review state and PR number (for example `PR review · COMMENTED · #3411`) so distinct submissions are distinguishable. Repeated syncs update those same records instead of inserting new ones.

## Common issues

| Symptom | Resolution |
| --- | --- |
| Git not found | Install Git for Windows, restart the terminal, re-run `dejavu init`. |
| GitHub sync skipped | `gh auth login`, then `dejavu sync --github`. No credentials are stored by DEJAVU. |
| No projects discovered | Pass the parent directory with `--scan-root`, e.g. `--scan-root C:\dev`; exclusions are in `dejavu settings`. |
| No sessions | Enable tracking with `dejavu shell enable`, or import PSReadLine history with `dejavu init`. |
| Dashboard says interactive terminal required | Run inside Windows Terminal/PowerShell with a TTY; CLI commands work in non-TTY. |
| Stale attention items | `dejavu sync --github`; freshness is shown on every GitHub-derived item. |
| Unexpected counts after re-import | Command inserts are idempotent; re-running `init` no longer inflates session counts. |
| Database integrity error | Run `dejavu db integrity`, then restore a validated backup with `dejavu restore <file> --yes`. |
| Restore rejected | Check the `.meta.json` sidecar, schema version and checksum; no file is changed on failed validation. |
| Want to stop tracking | `dejavu shell pause` or `dejavu shell disable` (reversible, profile backed up). |

## Logs and data location

`%APPDATA%\dejavu` contains `data\dejavu.db`, `config.json`, `logs\dejavu.jsonl` and `shell\captured.jsonl`. Diagnostics never print tokens or command output.
