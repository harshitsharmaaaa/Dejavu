# Database and Retention

SQLite via `better-sqlite3`, WAL journal mode, foreign keys enabled. All timestamps are canonical UTC ISO strings; display is local time.

## Migrations

`001_initial`, `002_extensions`, `003_intelligence` are applied in order and recorded in `_migrations`. Migration 003 adds `git_status_observations`, `sync_checkpoints`, extra check/review columns and indexes. Column additions and FTS5 setup are guarded so re-running migrations is safe. A one-time bounded normalization converts legacy non-UTC timestamps.

## Commands

```powershell
dejavu db stats            # size, WAL size, table counts, indexes, retention, migrations
dejavu db integrity        # quick_check + integrity_check
dejavu db optimize         # integrity gate, WAL checkpoint(TRUNCATE), ANALYZE
dejavu cleanup --dry-run   # counts, boundary, estimated bytes; deletes nothing
dejavu cleanup --confirm   # explicit retention cleanup
dejavu cleanup --confirm --include-git
```

Retention defaults: commands, file events and activity events 365 days; sessions forever. Commits, PRs, reviews, checks and branch observations are preserved unless `--include-git` is passed explicitly. No cleanup is silent.

## Performance

All service reads are bounded (projects 200, commits 300, PRs 600, events 300, sessions 100, commands 300, search 50–200). Path lookups filter in SQL before comparing in JavaScript. GitHub sync uses checkpoints and skips unchanged PRs. FTS5 is used when available.
