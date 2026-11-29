# Backup and Restore

```powershell
dejavu backup
dejavu backup --output C:\backups\dejavu-2026-11-29.db
dejavu restore C:\backups\dejavu-2026-11-29.db
dejavu restore C:\backups\dejavu-2026-11-29.db --yes
```

## Backup

Backups use SQLite's online backup API (`db.backup()`), so WAL contents are included. Each backup produces:

- `<output>.db` — the consistent database copy
- `<output>.db.meta.json` — format, version, schema version, creation time, SHA-256, integrity result, migration list and record counts

The v0.2 `export` behaviour (base64 of the live database file) was unsafe with WAL and has been replaced. `dejavu export --backup` uses the same safe mechanism.

## Restore

Restore validates format, version, schema compatibility, checksum, required migrations and `integrity_check`. Without `--yes` it performs validation only and changes nothing. With `--yes` it:

1. Checkpoints the current database and copies it to `<path>.pre-restore-<timestamp>.bak`
2. Removes stale `-wal`/`-shm` files
3. Replaces the database with the validated backup

## Recovery notes

- **Corrupt backup** — validation fails before any file is touched; use an earlier backup.
- **Incompatible schema** — upgrade DEJAVU or restore with a matching version; no forced overwrite.
- **Permission errors / busy checkpoint** — restore aborts before any file is changed; the original database remains in place.
- **Failure during the final copy** — if a safety copy exists, restore attempts to recover the previous database automatically and reports the failure together with the safety-copy path. Without a safety copy, the result explicitly says the target may be incomplete; verify integrity before continuing.
- **Wrong confirmation** — validation-only runs never modify the database.
