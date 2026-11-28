import { existsSync, readdirSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import Database from 'better-sqlite3';
import { DatabaseError } from '../errors.js';

const MIGRATIONS_001 = `
CREATE TABLE IF NOT EXISTS _migrations (
  name TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_activity_at TEXT NULL,
  created_by_scan TEXT NOT NULL DEFAULT 'user'
);

CREATE INDEX IF NOT EXISTS idx_projects_last_activity ON projects (last_activity_at);

CREATE TABLE IF NOT EXISTS repositories (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  local_path TEXT NOT NULL UNIQUE,
  remote_url TEXT NULL,
  default_branch TEXT NULL,
  is_private INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_repos_full_name ON repositories (full_name);
CREATE INDEX IF NOT EXISTS idx_repos_local_path ON repositories (local_path);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  shell TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NULL,
  command_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS terminal_commands (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  command TEXT NOT NULL,
  cwd TEXT NULL,
  executed_at TEXT NOT NULL,
  exit_status INTEGER NULL,
  source TEXT NOT NULL,
  redacted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions (id)
);

CREATE INDEX IF NOT EXISTS idx_tc_executed_at ON terminal_commands (executed_at);
CREATE INDEX IF NOT EXISTS idx_tc_session ON terminal_commands (session_id);

CREATE TABLE IF NOT EXISTS activity_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  project_id TEXT NULL,
  repository_id TEXT NULL,
  branch TEXT NULL,
  commit_id TEXT NULL,
  pr_id TEXT NULL,
  session_id TEXT NULL,
  source TEXT NOT NULL,
  association TEXT NOT NULL DEFAULT 'none',
  confidence REAL NOT NULL DEFAULT 0.0,
  collected_at TEXT NOT NULL,
  sync_status TEXT NOT NULL DEFAULT 'fresh',
  FOREIGN KEY (repository_id) REFERENCES repositories (id),
  FOREIGN KEY (project_id) REFERENCES projects (id)
);

CREATE INDEX IF NOT EXISTS idx_ae_occurred_at ON activity_events (occurred_at);
CREATE INDEX IF NOT EXISTS idx_ae_repository ON activity_events (repository_id);
CREATE INDEX IF NOT EXISTS idx_ae_type ON activity_events (type);
CREATE INDEX IF NOT EXISTS idx_ae_pr ON activity_events (pr_id);

CREATE TABLE IF NOT EXISTS branch_observations (
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL,
  branch TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_event_at TEXT NULL,
  FOREIGN KEY (repository_id) REFERENCES repositories (id)
);

CREATE TABLE IF NOT EXISTS commits (
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL,
  hash TEXT NOT NULL,
  message TEXT NOT NULL,
  author TEXT NULL,
  author_at TEXT NULL,
  committed_at TEXT NOT NULL,
  FOREIGN KEY (repository_id) REFERENCES repositories (id)
);

CREATE TABLE IF NOT EXISTS pull_requests (
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL,
  author TEXT NULL,
  source_branch TEXT NULL,
  target_branch TEXT NULL,
  url TEXT NULL,
  created_at TEXT NULL,
  updated_at TEXT NULL,
  merged_at TEXT NULL,
  closed_at TEXT NULL,
  review_decision TEXT NULL,
  failed_checks INTEGER NOT NULL DEFAULT 0,
  pending_checks INTEGER NOT NULL DEFAULT 0,
  last_sync_at TEXT NULL,
  UNIQUE (repository_id, number),
  FOREIGN KEY (repository_id) REFERENCES repositories (id)
);

CREATE INDEX IF NOT EXISTS idx_pr_repo_state ON pull_requests (repository_id, state);
CREATE INDEX IF NOT EXISTS idx_pr_updated_at ON pull_requests (updated_at);

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  pull_request_id TEXT NOT NULL,
  author TEXT NULL,
  state TEXT NOT NULL,
  submitted_at TEXT NULL,
  FOREIGN KEY (pull_request_id) REFERENCES pull_requests (id)
);

CREATE TABLE IF NOT EXISTS check_runs (
  id TEXT PRIMARY KEY,
  pull_request_id TEXT NOT NULL,
  name TEXT NULL,
  status TEXT NULL,
  conclusion TEXT NULL,
  started_at TEXT NULL,
  completed_at TEXT NULL,
  FOREIGN KEY (pull_request_id) REFERENCES pull_requests (id)
);

CREATE TABLE IF NOT EXISTS sync_metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

const MIGRATIONS_002 = `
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
`;

const EMBEDDED_MIGRATIONS: Record<string, string> = {
  '001_initial': MIGRATIONS_001,
  '002_extensions': MIGRATIONS_002,
};

function getMigrationsDir(): string | null {
  try {
    const currentFile = fileURLToPath(import.meta.url);
    const candidate1 = join(dirname(currentFile), 'migrations');
    if (existsSync(candidate1)) return candidate1;
    const candidate2 = join(process.cwd(), 'src', 'core', 'db', 'migrations');
    if (existsSync(candidate2)) return candidate2;
  } catch {
    // Ignore and fallback to embedded
  }
  return null;
}

export function runMigrations(db: InstanceType<typeof Database>): void {
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied = new Set(
    (db.prepare('SELECT name FROM _migrations').all() as Array<{ name: string }>).map((r) => r.name),
  );

  const migrationsToRun: Array<{ name: string; sql: string }> = [];

  const migrationsDir = getMigrationsDir();
  if (migrationsDir && existsSync(migrationsDir)) {
    const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      const name = file.replace(/\.sql$/, '');
      const sql = readFileSync(join(migrationsDir, file), 'utf-8');
      migrationsToRun.push({ name, sql });
    }
  }

  // Ensure any embedded migrations are included if files were not found
  for (const [name, sql] of Object.entries(EMBEDDED_MIGRATIONS)) {
    if (!migrationsToRun.some((m) => m.name === name)) {
      migrationsToRun.push({ name, sql });
    }
  }

  migrationsToRun.sort((a, b) => a.name.localeCompare(b.name));

  for (const { name, sql } of migrationsToRun) {
    if (applied.has(name)) continue;
    try {
      db.transaction(() => {
        db.exec(sql);
        db.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(name, new Date().toISOString());
      })();
      applied.add(name);
    } catch (error) {
      throw new DatabaseError('Failed to apply migration ' + name + ': ' + String(error));
    }
  }
}
