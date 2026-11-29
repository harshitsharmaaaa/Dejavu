import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import { openDatabase } from '../../src/core/db/database.js';
import { emptySnapshot, loadSnapshot } from '../../src/tui/data/queries.js';
import { checkStatus, reviewStatus } from '../../src/tui/lib/filters.js';

describe('TUI data accuracy', () => {
  let dir: string;
  let originalAppData: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dejavu-data-test-'));
    originalAppData = process.env.APPDATA;
    process.env.APPDATA = dir;
    const db = openDatabase();
    runMigrations(db);
    const store = new Store(db);
    const now = new Date('2026-01-02T12:34:00.000Z').toISOString();

    store.upsertProject('C:\\work\\api', 'api');
    store.upsertProject('C:\\Temp\\dejavu-init-test-123\\repo1', 'repo1');
    const repoId = store.upsertRepository('C:\\work\\api', 'acme/api', 'https://github.com/acme/api', 'main');
    store.upsertCommit(repoId, 'abc123', 'Add health check', 'dev', now);
    store.upsertBranchObservation(repoId, 'main', now);
    store.upsertPullRequest({
      repositoryId: repoId, repositoryFullName: 'acme/api', number: 5,
      title: 'Fix crash', state: 'open', author: 'dev', sourceBranch: 'fix/crash',
      targetBranch: 'main', url: 'https://github.com/acme/api/pull/5', createdAt: now,
      updatedAt: now, mergedAt: null, closedAt: null, reviewDecision: 'REVIEW_REQUIRED',
      failedChecks: 1, pendingChecks: 0,
    });
    store.insertEvent({
      type: 'pr_review', occurredAt: now, projectId: null, repositoryId: repoId,
      branch: 'fix/crash', commitId: null, prId: '5', sessionId: null,
      source: 'github', association: 'verified', confidence: 1,
    });
    store.insertCommand({
      command: 'node .\\dist\\index.js doctor', cwd: 'C:\\dev\\dejavu',
      executedAt: now, exitStatus: 0, sessionId: 's1', source: 'prospective',
    });
    store.insertCommand({
      command: 'git commit -m feature', cwd: 'C:\\work\\api',
      executedAt: now, exitStatus: 0, sessionId: 's1', source: 'prospective',
    });
    store.setSyncMetadata('github_last_sync', now);
    db.close();
  });

  afterEach(() => {
    if (originalAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = originalAppData;
    rmSync(dir, { recursive: true, force: true });
  });

  it('separates genuine projects from generated test fixtures', () => {
    const snapshot = loadSnapshot();
    expect(snapshot.health.database).toBe('ok');
    expect(snapshot.projects).toHaveLength(1);
    expect(snapshot.projects[0].name).toBe('api');
    expect(snapshot.fixtures).toHaveLength(1);
    expect(snapshot.counts.projects).toBe(1);
    expect(snapshot.counts.fixtureProjects).toBe(1);
  });

  it('reports local commits independently of GitHub pull requests', () => {
    const snapshot = loadSnapshot();
    expect(snapshot.counts.commits).toBe(1);
    expect(snapshot.commits[0].repositoryName).toBe('acme/api');
    expect(snapshot.counts.prs).toBe(1);
  });

  it('resolves repository full names instead of exposing internal ids', () => {
    const snapshot = loadSnapshot();
    expect(snapshot.prs[0].repositoryName).toBe('acme/api');
    expect(snapshot.prs[0].repositoryName).not.toContain('repo_');
  });

  it('keeps CI and review signals separate and honest', () => {
    const snapshot = loadSnapshot();
    const pr = snapshot.prs[0];
    expect(checkStatus(pr)).toBe('failed');
    expect(reviewStatus(pr)).toBe('awaiting');
    expect(snapshot.attention.map((item) => item.kind)).toContain('failed-ci');
    expect(snapshot.attention.map((item) => item.kind)).toContain('awaiting-review');
  });

  it('tags DEJAVU administrative commands without discarding user commands', () => {
    const snapshot = loadSnapshot();
    const admin = snapshot.commands.find((command) => command.command.includes('doctor'));
    const user = snapshot.commands.find((command) => command.command.startsWith('git commit'));
    expect(admin?.isAdmin).toBe(true);
    expect(user?.isAdmin).toBe(false);
  });

  it('enriches distinct review events without multiplying timeline rows', () => {
    const db = openDatabase();
    const store = new Store(db);
    const prId = (db.prepare('SELECT id FROM pull_requests WHERE number = 5').get() as { id: string }).id;
    const at = new Date('2026-01-02T12:40:00.000Z').toISOString();
    for (const [id, state] of [['1001', 'COMMENTED'], ['1002', 'APPROVED']] as const) {
      store.upsertReview({ id, pullRequestId: prId, author: 'reviewer', state, submittedAt: at, url: null });
      store.insertEvent({
        id: 'evt:rev:' + id, type: 'pr_review', occurredAt: at, projectId: null,
        repositoryId: null, branch: 'fix/crash', commitId: null, prId: '5',
        sessionId: null, source: 'github', association: 'verified', confidence: 1,
      });
    }
    db.close();
    const events = loadSnapshot().events.filter((event) => event.type === 'pr_review');
    const enriched = events.filter((event) => event.reviewState !== null);
    expect(enriched).toHaveLength(2);
    expect(new Set(enriched.map((event) => event.reviewState)).size).toBe(2);
    for (const event of enriched) expect(event.prNumber).toBe('5');
    expect(loadSnapshot().events.filter((event) => event.id === 'evt:rev:1001')).toHaveLength(1);
  });

  it('uses explicit unknown states in the empty snapshot', () => {
    const empty = emptySnapshot();
    expect(empty.health.database).toBe('unknown');
    expect(empty.github.hasData).toBe(false);
    expect(empty.github.isStale).toBe(true);
    expect(empty.counts.commits).toBe(0);
    expect(empty.projects).toEqual([]);
  });
});
