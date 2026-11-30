import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import Database from 'better-sqlite3';
import { runMigrations } from '../../src/core/db/migrations.js';
import { PURGE_TABLES, Store } from '../../src/core/db/store.js';

describe('Store persistence', () => {
  let dir: string;
  let db: InstanceType<typeof Database>;
  let store: Store;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dejavu-test-'));
    db = new Database(join(dir, 'test.db'));
    runMigrations(db);
    store = new Store(db);
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('upserts a project without duplicating it', () => {
    const first = store.upsertProject('/projects/example', 'example', 'scan');
    const second = store.upsertProject('/projects/example', 'example', 'scan');
    expect(first).toBe(second);
    expect(store.count('projects')).toBe(1);
  });

  it('upserts a pull request without duplicating it', () => {
    const pr = {
      repositoryId: 'acme/repo', repositoryFullName: 'acme/repo', number: 7,
      title: 'Fix', state: 'open' as const, author: 'dev', sourceBranch: 'fix',
      targetBranch: 'main', url: 'https://github.com/acme/repo/pull/7',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      mergedAt: null, closedAt: null, reviewDecision: null, failedChecks: 0, pendingChecks: 0,
    };
    store.upsertPullRequest(pr);
    store.upsertPullRequest({ ...pr, title: 'Fix updated' });
    expect(store.count('pull_requests')).toBe(1);
    expect(store.listPullRequests()[0].title).toBe('Fix updated');
  });

  it('detects duplicate branch observations', () => {
    const repoId = store.upsertRepository('/projects/example', 'local/example');
    expect(store.hasBranchObservedEvent(repoId, 'main')).toBe(false);
    store.insertEvent({
      type: 'branch_observed', occurredAt: new Date().toISOString(),
      projectId: null, repositoryId: repoId, branch: 'main', commitId: null,
      prId: null, sessionId: null, source: 'git', association: 'verified', confidence: 1,
    });
    expect(store.hasBranchObservedEvent(repoId, 'main')).toBe(true);
  });

  it('runs migrations idempotently', () => {
    runMigrations(db);
    const rows = db.prepare('SELECT name FROM _migrations').all() as Array<{ name: string }>;
    expect(rows.length).toBeGreaterThanOrEqual(1);
    const countBefore = rows.length;
    runMigrations(db);
    const rowsAfter = db.prepare('SELECT name FROM _migrations').all() as Array<{ name: string }>;
    expect(rowsAfter.length).toBe(countBefore);
  });

  it('purges every collected table transactionally while preserving identity rows', () => {
    const projectId = store.upsertProject('/projects/purge-me', 'purge-me', 'scan');
    const repoId = store.upsertRepository('/projects/purge-me', 'local/purge-me', null, 'main');
    const now = new Date().toISOString();
    const insert = (sql: string, ...params: unknown[]) => db.prepare(sql).run(...params);

    insert('INSERT INTO sessions (id, shell, started_at) VALUES (?, ?, ?)', 's1', 'powershell', now);
    insert('INSERT INTO terminal_commands (id, session_id, command, executed_at, source, created_at) VALUES (?, ?, ?, ?, ?, ?)', 'c1', 's1', 'password=secret123', now, 'shell', now);
    insert('INSERT INTO activity_events (id, type, occurred_at, project_id, repository_id, source, collected_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'e1', 'commit', now, projectId, repoId, 'git', now);
    insert('INSERT INTO commits (id, repository_id, hash, message, committed_at) VALUES (?, ?, ?, ?, ?)', 'cm1', repoId, 'abc123', 'feat: test', now);
    insert('INSERT INTO branch_observations (id, repository_id, branch, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', 'b1', repoId, 'main', now, now);
    insert('INSERT INTO git_status_observations (id, repository_id, observed_at) VALUES (?, ?, ?)', 'g1', repoId, now);
    insert('INSERT INTO ingestion_checkpoints (source, file_path, updated_at) VALUES (?, ?, ?)', 'shell', 'captured.jsonl', now);
    insert('INSERT INTO sync_checkpoints (source, updated_at) VALUES (?, ?)', 'github', now);
    insert('INSERT INTO sync_metadata (key, value, updated_at) VALUES (?, ?, ?)', 'lastSync', now, now);

    store.purge(null);

    for (const table of PURGE_TABLES) {
      expect((db.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n, table).toBe(0);
    }
    expect(store.count('projects')).toBe(1);
    expect(store.count('repositories')).toBe(1);
    const fk = db.pragma('foreign_key_check') as unknown[];
    expect(fk.length).toBe(0);
  });
});
