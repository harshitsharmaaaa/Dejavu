-- v0.3 additive schema. No existing table, index or row is dropped.
CREATE TABLE IF NOT EXISTS git_status_observations (
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL,
  branch TEXT NULL,
  head_sha TEXT NULL,
  staged_count INTEGER NOT NULL DEFAULT 0,
  unstaged_count INTEGER NOT NULL DEFAULT 0,
  untracked_count INTEGER NOT NULL DEFAULT 0,
  ahead INTEGER NOT NULL DEFAULT 0,
  behind INTEGER NOT NULL DEFAULT 0,
  upstream TEXT NULL,
  remote TEXT NULL,
  is_detached INTEGER NOT NULL DEFAULT 0,
  observed_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'git',
  confidence REAL NOT NULL DEFAULT 1.0,
  FOREIGN KEY (repository_id) REFERENCES repositories (id)
);

CREATE INDEX IF NOT EXISTS idx_git_status_repo_time ON git_status_observations (repository_id, observed_at);
CREATE INDEX IF NOT EXISTS idx_git_status_branch ON git_status_observations (branch);

CREATE TABLE IF NOT EXISTS sync_checkpoints (
  source TEXT PRIMARY KEY,
  last_attempt_at TEXT NULL,
  last_success_at TEXT NULL,
  status TEXT NOT NULL DEFAULT 'unknown',
  message TEXT NULL,
  cursor TEXT NULL,
  item_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- Review comment bodies are added defensively; older databases get the same
-- column through migrations.ts ensureColumn().
-- (Applied there because SQLite cannot express ADD COLUMN IF NOT EXISTS.)

CREATE INDEX IF NOT EXISTS idx_sync_checkpoints_status ON sync_checkpoints (status);
CREATE INDEX IF NOT EXISTS idx_activity_project_time ON activity_events (project_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_activity_sync ON activity_events (sync_status);
CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions (started_at);
CREATE INDEX IF NOT EXISTS idx_prs_state ON pull_requests (state);
CREATE INDEX IF NOT EXISTS idx_file_events_time ON file_events (occurred_at);
