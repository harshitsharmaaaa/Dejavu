# DEJAVU Database Schema

- **Engine:** SQLite via `better-sqlite3` (primary driver; v13 requires Node.js >= 22).
- **Fallback (evaluated):** Node.js built-in `node:sqlite` (available Node >= 22) - considered as a no-native-module fallback; validation required before adoption (see `docs/ARCHITECTURE.md` storage decision).
- **Location:** platform app-data directory (Windows: `%APPDATA%\dejavu\data\dejavu.db`).
- **Migrations:** numbered SQL files + `_migrations` journal table.

## Tables

### `projects`
| Column | Type | Constraints |
|---|---|---|
| `id` | TEXT | PK |
| `path` | TEXT | NOT NULL, UNIQUE |
| `name` | TEXT | NOT NULL |
| `created_at` | TEXT | NOT NULL (UTC ISO-8601) |
| `last_activity_at` | TEXT | NULL |
| `created_by_scan` | TEXT | NOT NULL DEFAULT 'user' (`user`/`scan`/`inferred`) |

### `repositories`
| Column | Type | Constraints |
|---|---|---|
| `id` | TEXT | PK |
| `full_name` | TEXT | NOT NULL |
| `local_path` | TEXT | NOT NULL, UNIQUE |
| `remote_url` | TEXT | NULL |
| `default_branch` | TEXT | NULL |
| `is_private` | INTEGER | NOT NULL DEFAULT 0 |
| `created_at` | TEXT | NOT NULL |
| `updated_at` | TEXT | NOT NULL |

### `sessions`
| Column | Type | Constraints |
|---|---|---|
| `id` | TEXT | PK |
| `shell` | TEXT | NOT NULL (`powershell`, `pwsh`, `other`) |
| `started_at` | TEXT | NOT NULL |
| `ended_at` | TEXT | NULL |
| `command_count` | INTEGER | NOT NULL DEFAULT 0 |

### `terminal_commands`
| Column | Type | Constraints |
|---|---|---|
| `id` | TEXT | PK |
| `session_id` | TEXT | NOT NULL, FK -> `sessions(id)` |
| `command` | TEXT | NOT NULL |
| `cwd` | TEXT | NULL |
| `executed_at` | TEXT | NOT NULL (UTC ISO-8601) |
| `exit_status` | INTEGER | NULL |
| `source` | TEXT | NOT NULL (`historical`/`prospective`) |
| `redacted` | INTEGER | NOT NULL DEFAULT 0 |
| `created_at` | TEXT | NOT NULL |

### `activity_events`
| Column | Type | Constraints |
|---|---|---|
| `id` | TEXT | PK |
| `type` | TEXT | NOT NULL (e.g. `command`, `branch_switched`, `commit`, `pr_opened`) |
| `occurred_at` | TEXT | NOT NULL (UTC ISO-8601) |
| `project_id` | TEXT | NULL, FK -> `projects(id)` |
| `repository_id` | TEXT | NULL, FK -> `repositories(id)` |
| `branch` | TEXT | NULL |
| `commit_id` | TEXT | NULL |
| `pr_id` | TEXT | NULL |
| `session_id` | TEXT | NULL |
| `source` | TEXT | NOT NULL |
| `association` | TEXT | NOT NULL DEFAULT 'none' (`none`/`verified`/`inferred`) |
| `confidence` | REAL | NOT NULL DEFAULT 0.0 |
| `collected_at` | TEXT | NOT NULL |
| `sync_status` | TEXT | NOT NULL DEFAULT 'fresh' (`fresh`/`stale`/`error`) |

### `branch_observations`
| Column | Type | Constraints |
|---|---|---|
| `id` | TEXT | PK |
| `repository_id` | TEXT | NOT NULL, FK |
| `branch` | TEXT | NOT NULL |
| `first_seen_at` | TEXT | NOT NULL |
| `last_seen_at` | TEXT | NOT NULL |
| `last_event_at` | TEXT | NULL |

### `commits`
| Column | Type | Constraints |
|---|---|---|
| `id` | TEXT | PK (hash) |
| `repository_id` | TEXT | NOT NULL, FK |
| `hash` | TEXT | NOT NULL |
| `message` | TEXT | NOT NULL |
| `author` | TEXT | NULL |
| `author_at` | TEXT | NULL |
| `committed_at` | TEXT | NOT NULL |

### `pull_requests`
| Column | Type | Constraints |
|---|---|---|
| `id` | TEXT | PK |
| `repository_id` | TEXT | NOT NULL, FK |
| `number` | INTEGER | NOT NULL |
| `title` | TEXT | NOT NULL |
| `state` | TEXT | NOT NULL (`open`/`closed`/`merged`) |
| `author` | TEXT | NULL |
| `source_branch` | TEXT | NULL |
| `target_branch` | TEXT | NULL |
| `url` | TEXT | NULL |
| `created_at` | TEXT | NULL |
| `updated_at` | TEXT | NULL |
| `merged_at` | TEXT | NULL |
| `closed_at` | TEXT | NULL |
| `review_decision` | TEXT | NULL |
| `failed_checks` | INTEGER | NOT NULL DEFAULT 0 |
| `pending_checks` | INTEGER | NOT NULL DEFAULT 0 |
| `last_sync_at` | TEXT | NULL |

Unique constraint: `UNIQUE (repository_id, number)`.

### `reviews`
- `id` PK, `pull_request_id` FK -> `pull_requests(id)`, `author` NULL, `state` NOT NULL, `submitted_at` NULL.

### `check_runs`
- `id` PK, `pull_request_id` FK -> `pull_requests(id)`, `name` NULL, `status` NULL, `conclusion` NULL, `started_at` NULL, `completed_at` NULL.

### `sync_metadata`
- `key` PK, `value` NOT NULL, `updated_at` NOT NULL - last successful sync timestamps per repo/PR.

### `user_config`
- `key` PK, `value` NOT NULL - scan roots, exclusions, retention, tracking toggles.

## Relationships
- `repositories` 1-N `commits` / `branch_observations` / `pull_requests` / `activity_events`.
- `pull_requests` 1-N `reviews`, `check_runs`.
- `sessions` 1-N `terminal_commands`.

## Migration and retention
- Forward-only numbered migrations with `_migrations` journal.
- Retention configurable via `user_config` (e.g., command/event retention windows); defaults conservative.