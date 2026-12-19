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

const MIGRATIONS_003 = `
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

CREATE INDEX IF NOT EXISTS idx_sync_checkpoints_status ON sync_checkpoints (status);
CREATE INDEX IF NOT EXISTS idx_activity_project_time ON activity_events (project_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_activity_sync ON activity_events (sync_status);
CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions (started_at);
CREATE INDEX IF NOT EXISTS idx_prs_state ON pull_requests (state);
CREATE INDEX IF NOT EXISTS idx_file_events_time ON file_events (occurred_at);
`;

const MIGRATIONS_004 = `
-- v0.4 additive schema. No existing table, index or row is dropped.
-- Snapshots store structured references and handoff-specific observations only;
-- they never copy terminal output, source contents or credentials.
CREATE TABLE IF NOT EXISTS handoffs (
  id TEXT PRIMARY KEY,
  project_id TEXT NULL,
  repository_id TEXT NULL,
  branch TEXT NULL,
  head_sha TEXT NULL,
  observed_at TEXT NULL,
  created_at TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  confidence TEXT NOT NULL DEFAULT 'unknown',
  freshness TEXT NOT NULL DEFAULT 'unknown',
  schema_version INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE SET NULL,
  FOREIGN KEY (repository_id) REFERENCES repositories (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_handoffs_project_time ON handoffs (project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_handoffs_created ON handoffs (created_at);

CREATE TABLE IF NOT EXISTS project_states (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  state TEXT NOT NULL,
  reason TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  confidence TEXT NOT NULL,
  freshness TEXT NOT NULL,
  missing_sources_json TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_project_states_project_time ON project_states (project_id, created_at);

CREATE TABLE IF NOT EXISTS worktrees (
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL,
  path TEXT NOT NULL,
  branch TEXT NULL,
  head_sha TEXT NULL,
  is_main INTEGER NOT NULL DEFAULT 0,
  is_detached INTEGER NOT NULL DEFAULT 0,
  available INTEGER NOT NULL DEFAULT 1,
  last_observed_at TEXT NOT NULL,
  FOREIGN KEY (repository_id) REFERENCES repositories (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_worktrees_repo ON worktrees (repository_id);
CREATE INDEX IF NOT EXISTS idx_worktrees_path ON worktrees (path);
`;

const MIGRATIONS_005 = `
-- PR conversation tracking. Additive only: bodies are secret-redacted before
-- storage, GitHub tokens are never stored, and local seen/snooze state is kept
-- separate from GitHub data so it can never alter remote conversations.
CREATE TABLE IF NOT EXISTS pr_comments (
  id TEXT PRIMARY KEY,
  github_id TEXT NOT NULL,
  pull_request_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  author TEXT NULL,
  body TEXT NULL,
  created_at TEXT NULL,
  updated_at TEXT NULL,
  url TEXT NULL,
  in_reply_to_id TEXT NULL,
  review_id TEXT NULL,
  thread_id TEXT NULL,
  path TEXT NULL,
  line INTEGER NULL,
  commit_id TEXT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE (pull_request_id, github_id, kind),
  FOREIGN KEY (pull_request_id) REFERENCES pull_requests (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_pr_comments_pr ON pr_comments (pull_request_id, created_at);
CREATE INDEX IF NOT EXISTS idx_pr_comments_author ON pr_comments (author, created_at);
CREATE INDEX IF NOT EXISTS idx_pr_comments_thread ON pr_comments (thread_id);

CREATE TABLE IF NOT EXISTS pr_review_threads (
  id TEXT PRIMARY KEY,
  pull_request_id TEXT NOT NULL,
  github_id TEXT NULL,
  is_resolved INTEGER NULL,
  is_outdated INTEGER NULL,
  path TEXT NULL,
  line INTEGER NULL,
  last_sync_at TEXT NULL,
  UNIQUE (pull_request_id, github_id),
  FOREIGN KEY (pull_request_id) REFERENCES pull_requests (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_pr_threads_pr ON pr_review_threads (pull_request_id);
CREATE INDEX IF NOT EXISTS idx_pr_threads_resolved ON pr_review_threads (is_resolved);

CREATE TABLE IF NOT EXISTS pr_conversation_state (
  conversation_key TEXT PRIMARY KEY,
  seen_at TEXT NULL,
  snoozed_until TEXT NULL,
  dismissed INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
`;

const EMBEDDED_MIGRATIONS: Record<string, string> = {
  '001_initial': MIGRATIONS_001,
  '002_extensions': MIGRATIONS_002,
  '003_intelligence': MIGRATIONS_003,
  '004_context_intelligence': MIGRATIONS_004,
  '005_pr_conversations': MIGRATIONS_005,
};

/**
 * Add a column only when it is absent. SQLite has no `ADD COLUMN IF NOT EXISTS`,
 * so this keeps upgrades safe even if a previous run stopped midway.
 */
function ensureColumn(db: InstanceType<typeof Database>, table: string, column: string, definition: string): void {
  const columns = db.prepare('PRAGMA table_info(' + table + ')').all() as Array<{ name: string }>;
  if (columns.some((entry) => entry.name === column)) return;
  db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition);
}

/**
 * FTS5 is bundled with better-sqlite3 but not with every SQLite build. Setup is
 * guarded and idempotent; search falls back to parameterized LIKE queries when
 * these tables are unavailable.
 */
function ensureSearchIndexes(db: InstanceType<typeof Database>): void {
  const flag = db.prepare("SELECT value FROM user_config WHERE key = 'fts5_schema_version'").get() as { value: string } | undefined;
  if (flag?.value === '1') return;
  const schema = `
      CREATE VIRTUAL TABLE IF NOT EXISTS fts_events USING fts5(
        id UNINDEXED, type, branch, source, project_id UNINDEXED,
        repository_id UNINDEXED, occurred_at UNINDEXED
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS fts_commands USING fts5(
        id UNINDEXED, command, cwd, occurred_at UNINDEXED
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS fts_projects USING fts5(
        id UNINDEXED, name, path
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS fts_commits USING fts5(
        id UNINDEXED, hash, message, author, occurred_at UNINDEXED
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS fts_prs USING fts5(
        id UNINDEXED, number UNINDEXED, title, state, repository_id UNINDEXED, updated_at UNINDEXED
      );

      CREATE TRIGGER IF NOT EXISTS fts_events_ai AFTER INSERT ON activity_events BEGIN
        INSERT INTO fts_events(rowid, id, type, branch, source, project_id, repository_id, occurred_at)
        VALUES (new.rowid, new.id, COALESCE(new.type,''), COALESCE(new.branch,''), COALESCE(new.source,''),
                COALESCE(new.project_id,''), COALESCE(new.repository_id,''), COALESCE(new.occurred_at,''));
      END;
      CREATE TRIGGER IF NOT EXISTS fts_events_ad AFTER DELETE ON activity_events BEGIN
        DELETE FROM fts_events WHERE rowid = old.rowid;
      END;
      CREATE TRIGGER IF NOT EXISTS fts_events_au AFTER UPDATE ON activity_events BEGIN
        DELETE FROM fts_events WHERE rowid = old.rowid;
        INSERT INTO fts_events(rowid, id, type, branch, source, project_id, repository_id, occurred_at)
        VALUES (new.rowid, new.id, COALESCE(new.type,''), COALESCE(new.branch,''), COALESCE(new.source,''),
                COALESCE(new.project_id,''), COALESCE(new.repository_id,''), COALESCE(new.occurred_at,''));
      END;

      CREATE TRIGGER IF NOT EXISTS fts_commands_ai AFTER INSERT ON terminal_commands BEGIN
        INSERT INTO fts_commands(rowid, id, command, cwd, occurred_at)
        VALUES (new.rowid, new.id, COALESCE(new.command,''), COALESCE(new.cwd,''), COALESCE(new.executed_at,''));
      END;
      CREATE TRIGGER IF NOT EXISTS fts_commands_ad AFTER DELETE ON terminal_commands BEGIN
        DELETE FROM fts_commands WHERE rowid = old.rowid;
      END;
      CREATE TRIGGER IF NOT EXISTS fts_commands_au AFTER UPDATE ON terminal_commands BEGIN
        DELETE FROM fts_commands WHERE rowid = old.rowid;
        INSERT INTO fts_commands(rowid, id, command, cwd, occurred_at)
        VALUES (new.rowid, new.id, COALESCE(new.command,''), COALESCE(new.cwd,''), COALESCE(new.executed_at,''));
      END;

      CREATE TRIGGER IF NOT EXISTS fts_projects_ai AFTER INSERT ON projects BEGIN
        INSERT INTO fts_projects(rowid, id, name, path) VALUES (new.rowid, new.id, COALESCE(new.name,''), COALESCE(new.path,''));
      END;
      CREATE TRIGGER IF NOT EXISTS fts_projects_ad AFTER DELETE ON projects BEGIN
        DELETE FROM fts_projects WHERE rowid = old.rowid;
      END;
      CREATE TRIGGER IF NOT EXISTS fts_projects_au AFTER UPDATE ON projects BEGIN
        DELETE FROM fts_projects WHERE rowid = old.rowid;
        INSERT INTO fts_projects(rowid, id, name, path) VALUES (new.rowid, new.id, COALESCE(new.name,''), COALESCE(new.path,''));
      END;

      CREATE TRIGGER IF NOT EXISTS fts_commits_ai AFTER INSERT ON commits BEGIN
        INSERT INTO fts_commits(rowid, id, hash, message, author, occurred_at)
        VALUES (new.rowid, new.id, COALESCE(new.hash,''), COALESCE(new.message,''), COALESCE(new.author,''), COALESCE(new.committed_at,''));
      END;
      CREATE TRIGGER IF NOT EXISTS fts_commits_ad AFTER DELETE ON commits BEGIN
        DELETE FROM fts_commits WHERE rowid = old.rowid;
      END;
      CREATE TRIGGER IF NOT EXISTS fts_commits_au AFTER UPDATE ON commits BEGIN
        DELETE FROM fts_commits WHERE rowid = old.rowid;
        INSERT INTO fts_commits(rowid, id, hash, message, author, occurred_at)
        VALUES (new.rowid, new.id, COALESCE(new.hash,''), COALESCE(new.message,''), COALESCE(new.author,''), COALESCE(new.committed_at,''));
      END;

      CREATE TRIGGER IF NOT EXISTS fts_prs_ai AFTER INSERT ON pull_requests BEGIN
        INSERT INTO fts_prs(rowid, id, number, title, state, repository_id, updated_at)
        VALUES (new.rowid, new.id, new.number, COALESCE(new.title,''), COALESCE(new.state,''), COALESCE(new.repository_id,''), COALESCE(new.updated_at,''));
      END;
      CREATE TRIGGER IF NOT EXISTS fts_prs_ad AFTER DELETE ON pull_requests BEGIN
        DELETE FROM fts_prs WHERE rowid = old.rowid;
      END;
      CREATE TRIGGER IF NOT EXISTS fts_prs_au AFTER UPDATE ON pull_requests BEGIN
        DELETE FROM fts_prs WHERE rowid = old.rowid;
        INSERT INTO fts_prs(rowid, id, number, title, state, repository_id, updated_at)
        VALUES (new.rowid, new.id, new.number, COALESCE(new.title,''), COALESCE(new.state,''), COALESCE(new.repository_id,''), COALESCE(new.updated_at,''));
      END;

      INSERT INTO fts_events(rowid, id, type, branch, source, project_id, repository_id, occurred_at)
        SELECT rowid, id, COALESCE(type,''), COALESCE(branch,''), COALESCE(source,''),
               COALESCE(project_id,''), COALESCE(repository_id,''), COALESCE(occurred_at,'') FROM activity_events;
      INSERT INTO fts_commands(rowid, id, command, cwd, occurred_at)
        SELECT rowid, id, COALESCE(command,''), COALESCE(cwd,''), COALESCE(executed_at,'') FROM terminal_commands;
      INSERT INTO fts_projects(rowid, id, name, path)
        SELECT rowid, id, COALESCE(name,''), COALESCE(path,'') FROM projects;
      INSERT INTO fts_commits(rowid, id, hash, message, author, occurred_at)
        SELECT rowid, id, COALESCE(hash,''), COALESCE(message,''), COALESCE(author,''), COALESCE(committed_at,'') FROM commits;
      INSERT INTO fts_prs(rowid, id, number, title, state, repository_id, updated_at)
        SELECT rowid, id, number, COALESCE(title,''), COALESCE(state,''), COALESCE(repository_id,''), COALESCE(updated_at,'') FROM pull_requests;
  `;
  try {
    db.transaction(() => {
      db.exec(schema);
      db.prepare("INSERT INTO user_config (key, value) VALUES ('fts5_schema_version', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    })();
  } catch {
    // FTS5 is optional. The transaction above rolls back partial schema or
    // backfill work, so the next startup can safely try again. The search
    // service detects missing tables and uses bounded LIKE queries instead.
  }
}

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

  // Post-migration hardening. Kept outside the numbered SQL files because
  // SQLite cannot express idempotent ALTER TABLE / virtual table creation.
  db.transaction(() => {
    ensureColumn(db, 'check_runs', 'url', 'TEXT NULL');
    ensureColumn(db, 'check_runs', 'commit_sha', 'TEXT NULL');
    ensureColumn(db, 'terminal_commands', 'timestamp_kind', "TEXT NOT NULL DEFAULT 'observed'");
    ensureColumn(db, 'reviews', 'url', 'TEXT NULL');
    ensureColumn(db, 'reviews', 'body', 'TEXT NULL');
  })();
  normalizeExistingTimestamps(db);
  ensureSearchIndexes(db);
}

/**
 * One-time normalization of timestamps written by v0.2 with non-UTC offsets
 * (for example Git's `+05:30`). Bounded batches keep migration time linear
 * and a metadata flag makes the operation idempotent.
 */
function normalizeExistingTimestamps(db: InstanceType<typeof Database>): void {
  const flag = 'utc_normalized_v03';
  const existing = db.prepare('SELECT value FROM user_config WHERE key = ?').get(flag) as { value: string } | undefined;
  if (existing?.value === '1') return;
  const targets: Array<[string, string]> = [
    ['projects', 'created_at'], ['projects', 'last_activity_at'],
    ['repositories', 'created_at'], ['repositories', 'updated_at'],
    ['sessions', 'started_at'], ['sessions', 'ended_at'],
    ['terminal_commands', 'executed_at'], ['terminal_commands', 'created_at'],
    ['activity_events', 'occurred_at'], ['activity_events', 'collected_at'],
    ['branch_observations', 'first_seen_at'], ['branch_observations', 'last_seen_at'],
    ['commits', 'author_at'], ['commits', 'committed_at'],
    ['pull_requests', 'created_at'], ['pull_requests', 'updated_at'],
    ['pull_requests', 'merged_at'], ['pull_requests', 'closed_at'], ['pull_requests', 'last_sync_at'],
    ['reviews', 'submitted_at'], ['check_runs', 'started_at'], ['check_runs', 'completed_at'],
    ['file_events', 'occurred_at'],
  ];
  db.transaction(() => {
    for (const [table, column] of targets) {
      const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);
      // Rows whose timestamp is not already canonical UTC do not end in "Z".
      // Page by rowid so unparseable values still advance the cursor and no
      // eligible row is skipped before the completion flag is written.
      let cursor = 0;
      for (;;) {
        const rows = db.prepare(
          `SELECT rowid AS rid, ${column} AS value FROM ${table}
            WHERE rowid > ? AND ${column} IS NOT NULL AND ${column} NOT LIKE '%Z'
            ORDER BY rowid LIMIT 500`,
        ).all(cursor) as Array<{ rid: number; value: string }>;
        if (rows.length === 0) break;
        for (const row of rows) {
          const parsed = new Date(row.value);
          if (!Number.isNaN(parsed.getTime())) update.run(parsed.toISOString(), row.rid);
          cursor = Math.max(cursor, row.rid);
        }
        if (rows.length < 500) break;
      }
    }
    db.prepare("INSERT INTO user_config (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run(flag);
  })();
}
