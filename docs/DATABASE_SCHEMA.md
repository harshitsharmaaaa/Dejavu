# DEJAVU Database Schema

> **v0.3 note:** Migration `003_intelligence` adds `git_status_observations`, `sync_checkpoints`, `check_runs.url`, `check_runs.commit_sha`, `reviews.url`, `reviews.body`, `terminal_commands.timestamp_kind` and additional indexes. FTS5 virtual tables are created when supported. All stored timestamps are canonical UTC. See [DATABASE.md](DATABASE.md).

- **Engine:** SQLite via `better-sqlite3` (v13, requires Node.js >= 22).
- **Location:** Platform app-data directory (Windows: `%APPDATA%\dejavu\data\dejavu.db`).
- **Migrations:** Numbered SQL migrations with `_migrations` journal table and compiled embedded definitions.

## Tables

### `projects`
| Column | Type | Constraints | Description |
|---|---|---|---|
| `id` | TEXT | PRIMARY KEY | Unique project identifier (`proj_...`) |
| `path` | TEXT | NOT NULL, UNIQUE | Absolute filesystem path |
| `name` | TEXT | NOT NULL | Project display name |
| `created_at` | TEXT | NOT NULL | UTC ISO-8601 |
| `last_activity_at` | TEXT | NULL | Timestamp of most recent activity |
| `created_by_scan` | TEXT | NOT NULL DEFAULT 'user' | `'user'`, `'scan'`, or `'inferred'` |

### `repositories`
| Column | Type | Constraints | Description |
|---|---|---|---|
| `id` | TEXT | PRIMARY KEY | Unique repository identifier (`repo_...`) |
| `full_name` | TEXT | NOT NULL | Repository name (`owner/repo` or `local/name`) |
| `local_path` | TEXT | NOT NULL, UNIQUE | Local filesystem path |
| `remote_url` | TEXT | NULL | Git remote origin URL |
| `default_branch` | TEXT | NULL | Default or current branch |
| `is_private` | INTEGER | NOT NULL DEFAULT 0 | 1 for private repository, 0 for public |
| `created_at` | TEXT | NOT NULL | UTC ISO-8601 |
| `updated_at` | TEXT | NOT NULL | UTC ISO-8601 |

### `sessions`
| Column | Type | Constraints | Description |
|---|---|---|---|
| `id` | TEXT | PRIMARY KEY | Unique session identifier (`<PID>-<time>-<rand>`) |
| `shell` | TEXT | NOT NULL | Shell executable (`pwsh`, `powershell`) |
| `started_at` | TEXT | NOT NULL | UTC ISO-8601 |
| `ended_at` | TEXT | NULL | UTC ISO-8601 when shell exited |
| `command_count` | INTEGER | NOT NULL DEFAULT 0 | Number of commands executed |

### `terminal_commands`
| Column | Type | Constraints | Description |
|---|---|---|---|
| `id` | TEXT | PRIMARY KEY | Unique command identifier (`cmd:...`) |
| `session_id` | TEXT | NOT NULL, FK -> `sessions(id)` | Associated session |
| `command` | TEXT | NOT NULL | Redacted command line text |
| `cwd` | TEXT | NULL | Working directory during execution |
| `executed_at` | TEXT | NOT NULL | UTC ISO-8601 |
| `exit_status` | INTEGER | NULL | Command exit code |
| `source` | TEXT | NOT NULL | `'historical'` or `'prospective'` |
| `redacted` | INTEGER | NOT NULL DEFAULT 0 | 1 if secrets were redacted |
| `created_at` | TEXT | NOT NULL | UTC ISO-8601 |

### `activity_events`
| Column | Type | Constraints | Description |
|---|---|---|---|
| `id` | TEXT | PRIMARY KEY | Unique event identifier (`evt:...`) |
| `type` | TEXT | NOT NULL | `command`, `branch_observed`, `pr_review`, `pr_checks_failed`, `file_created`, `file_modified`, `file_deleted` |
| `occurred_at` | TEXT | NOT NULL | UTC ISO-8601 |
| `project_id` | TEXT | NULL, FK -> `projects(id)` | Resolved project |
| `repository_id` | TEXT | NULL, FK -> `repositories(id)` | Resolved Git repository |
| `branch` | TEXT | NULL | Active Git branch name |
| `commit_id` | TEXT | NULL | Associated commit hash |
| `pr_id` | TEXT | NULL | Associated pull request number |
| `session_id` | TEXT | NULL | Associated session ID |
| `source` | TEXT | NOT NULL | `terminal`, `git`, `github`, `file_system` |
| `association` | TEXT | NOT NULL DEFAULT 'none' | `'none'`, `'verified'`, `'inferred'` |
| `confidence` | REAL | NOT NULL DEFAULT 0.0 | Confidence score (0.0 to 1.0) |
| `collected_at` | TEXT | NOT NULL | UTC ISO-8601 |
| `sync_status` | TEXT | NOT NULL DEFAULT 'fresh' | `'fresh'`, `'stale'`, `'error'` |

### `branch_observations`
| Column | Type | Constraints |
|---|---|---|
| `id` | TEXT | PRIMARY KEY (`<repoId>:<branch>`) |
| `repository_id` | TEXT | NOT NULL, FK -> `repositories(id)` |
| `branch` | TEXT | NOT NULL |
| `first_seen_at` | TEXT | NOT NULL |
| `last_seen_at` | TEXT | NOT NULL |
| `last_event_at` | TEXT | NULL |

### `commits`
| Column | Type | Constraints |
|---|---|---|
| `id` | TEXT | PRIMARY KEY (`<repoId>:<hash>`) |
| `repository_id` | TEXT | NOT NULL, FK -> `repositories(id)` |
| `hash` | TEXT | NOT NULL |
| `message` | TEXT | NOT NULL |
| `author` | TEXT | NULL |
| `author_at` | TEXT | NULL |
| `committed_at` | TEXT | NOT NULL |

### `pull_requests`
| Column | Type | Constraints |
|---|---|---|
| `id` | TEXT | PRIMARY KEY (`<repoId>:<number>`) |
| `repository_id` | TEXT | NOT NULL, FK -> `repositories(id)` |
| `number` | INTEGER | NOT NULL |
| `title` | TEXT | NOT NULL |
| `state` | TEXT | NOT NULL (`open`, `closed`, `merged`) |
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
| Column | Type | Constraints |
|---|---|---|
| `id` | TEXT | PRIMARY KEY |
| `pull_request_id` | TEXT | NOT NULL, FK -> `pull_requests(id)` |
| `author` | TEXT | NULL |
| `state` | TEXT | NOT NULL (`APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, `DISMISSED`) |
| `submitted_at` | TEXT | NULL |

### `check_runs`
| Column | Type | Constraints |
|---|---|---|
| `id` | TEXT | PRIMARY KEY |
| `pull_request_id` | TEXT | NOT NULL, FK -> `pull_requests(id)` |
| `name` | TEXT | NULL |
| `status` | TEXT | NULL (`queued`, `in_progress`, `completed`) |
| `conclusion` | TEXT | NULL (`success`, `failure`, `cancelled`, `timed_out`, `neutral`, `skipped`, `action_required`) |
| `started_at` | TEXT | NULL |
| `completed_at` | TEXT | NULL |

### `ingestion_checkpoints`
| Column | Type | Constraints | Description |
|---|---|---|---|
| `source` | TEXT | PRIMARY KEY | Checkpoint source identifier (`powershell_jsonl`) |
| `file_path` | TEXT | NOT NULL | Spool file path |
| `last_byte_offset` | INTEGER | NOT NULL DEFAULT 0 | Last ingested byte offset |
| `last_line` | INTEGER | NOT NULL DEFAULT 0 | Ingested line count |
| `last_event_at` | TEXT | NULL | Timestamp of latest ingested record |
| `updated_at` | TEXT | NOT NULL | Checkpoint update timestamp |

### `file_events`
| Column | Type | Constraints | Description |
|---|---|---|---|
| `id` | TEXT | PRIMARY KEY | Unique file event ID (`fevt_...`) |
| `project_id` | TEXT | NULL, FK -> `projects(id)` | Associated project |
| `path` | TEXT | NOT NULL | Full file path |
| `event_type` | TEXT | NOT NULL | `file_created`, `file_modified`, `file_deleted` |
| `occurred_at` | TEXT | NOT NULL | UTC ISO-8601 |
| `session_id` | TEXT | NULL | Associated terminal session |
| `source` | TEXT | NOT NULL DEFAULT 'file_system' | Event source |

### `sync_metadata`
| Column | Type | Constraints | Description |
|---|---|---|---|
| `key` | TEXT | PRIMARY KEY | Metadata key (`github_last_sync`) |
| `value` | TEXT | NOT NULL | Metadata value |
| `updated_at` | TEXT | NOT NULL | Last updated timestamp |

### `user_config`
| Column | Type | Constraints |
|---|---|---|
| `key` | TEXT | PRIMARY KEY |
| `value` | TEXT | NOT NULL |
