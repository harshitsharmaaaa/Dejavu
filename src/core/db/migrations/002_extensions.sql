CREATE TABLE IF NOT EXISTS ingestion_checkpoints (
  source TEXT PRIMARY KEY,
  file_path TEXT NOT NULL,
  last_byte_offset INTEGER NOT NULL DEFAULT 0,
  last_line INTEGER NOT NULL DEFAULT 0,
  last_event_at TEXT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS file_events (
  id TEXT PRIMARY KEY,
  project_id TEXT NULL,
  path TEXT NOT NULL,
  event_type TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  session_id TEXT NULL,
  source TEXT NOT NULL DEFAULT 'file_system',
  FOREIGN KEY (project_id) REFERENCES projects (id)
);

CREATE INDEX IF NOT EXISTS idx_file_events_project ON file_events (project_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_reviews_pr ON reviews (pull_request_id);
CREATE INDEX IF NOT EXISTS idx_check_runs_pr ON check_runs (pull_request_id);
