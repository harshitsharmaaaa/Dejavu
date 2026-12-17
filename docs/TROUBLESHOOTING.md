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
| Dashboard says interactive terminal required | Run inside an interactive terminal with a TTY (Windows Terminal/PowerShell on Windows; Terminal.app, iTerm2 or another TTY-capable terminal on macOS); CLI commands work in non-TTY. |
| macOS shell history was not imported | Confirm Zsh/Bash/Fish history files exist (`~/.zsh_history`, `~/.bash_history`, `~/.local/share/fish/fish_history`) and rerun `dejavu init` without `--skip-history`, or check `dejavu status`. Missing/unreadable files are skipped safely. |
| macOS continuous tracking is not capturing | Run `dejavu shell status`; ensure hooks are enabled (`tracking.enabled` true, `tracking.shellIntegration` not false) and not paused, `node` is on your login shell `PATH`, `config.json` is valid JSON, then open a new terminal session. `dejavu shell enable` writes marker-guarded rc snippets and hook files; `dejavu shell disable` removes the snippets and generated helper/hook files (backups remain) and stops already-open shells immediately. |
| Want optional scheduled sync on macOS | Run `dejavu background enable --interval 60`; check `dejavu background status`; remove with `dejavu background disable`. No root/Full Disk Access is required or requested. The plist forwards only the `PATH` captured from the process running `background enable` (not necessarily a login-shell `PATH`). |
| `background enable` reports `launchctl bootstrap failed` | The plist was written but launchd did not load it (for example no logged-in GUI session or an existing job conflict). Read the reported launchctl error, inspect the plist path, then load manually or remove with `dejavu background disable`. The command exits non-zero rather than claiming success. |
| `background disable` says launchd still reports the job loaded | The plist was removed, but launchd still holds the label. Run the suggested `launchctl bootout gui/<uid>/dev.dejavu.sync` or log out/in; re-check with `dejavu background status`. No sudo is needed for your own `gui/<uid>` domain. |
| GitHub CLI shown as unauthenticated or no account name | DEJAVU only reports authenticated when `gh auth status` succeeds and shows a logged-in account; run `gh auth login` and check `gh auth status`. It never stores tokens and no longer prints `@null`. |
| Stale attention items | `dejavu sync --github`; freshness is shown on every GitHub-derived item. |
| Unexpected counts after re-import | Command inserts are idempotent; re-running `init` no longer inflates session counts. |
| Database integrity error | Run `dejavu db integrity`, then restore a validated backup with `dejavu restore <file> --yes`. |
| Restore rejected | Check the `.meta.json` sidecar, schema version and checksum; no file is changed on failed validation. |
| Want to stop tracking | `dejavu shell pause` or `dejavu shell disable` (reversible, profile backed up). |

## Logs and data location

`%APPDATA%\dejavu` contains `data\dejavu.db`, `config.json`, `logs\dejavu.jsonl` and `shell\captured.jsonl`. Diagnostics never print tokens or command output.
