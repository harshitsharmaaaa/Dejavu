# Unified Search

```powershell
dejavu search "authentication"
dejavu search auth --project alpha --type commit
dejavu search --after 2026-11-01 --type pr
dejavu search --branch feature/auth
dejavu search --repo acme/alpha --session sess-1 --pr 12 --limit 25
```

Search covers projects, repositories, commands, sessions, branches, commits, PRs, reviews, file events and activity events.

## Deterministic parsing

Flags: `--project`, `--repo`, `--type`, `--after`, `--before`, `--branch`, `--session`, `--pr`, `--limit`. Remaining tokens form the text query. Unknown flags are reported and ignored. The same input always produces the same parsed query.

## Engine

SQLite FTS5 virtual tables with triggers are created when supported; all MATCH strings are quoted and bound as parameters. If FTS5 is unavailable, search transparently falls back to parameterized `LIKE` queries. Results are bounded (default 50, maximum 200) and sorted by timestamp.

The CLI and the interactive TUI search view both call `services/search.ts`.
