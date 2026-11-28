import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import Database from 'better-sqlite3';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';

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
});
