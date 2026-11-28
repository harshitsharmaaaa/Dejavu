import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import Database from 'better-sqlite3';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import { openDatabase } from '../../src/core/db/database.js';
import { searchStore } from '../../src/tui/data/queries.js';
import { groupByDate, localDateKey, localTime, normalizeQuery, truncate } from '../../src/tui/lib/search.js';

describe('TUI search behaviour', () => {
  let dir: string;
  let originalAppData: string | undefined;
  let db: InstanceType<typeof Database>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dejavu-search-test-'));
    originalAppData = process.env.APPDATA;
    process.env.APPDATA = dir;
    db = openDatabase();
    runMigrations(db);
    const store = new Store(db);
    const now = new Date('2026-01-02T12:34:00.000Z').toISOString();
    const repoId = store.upsertRepository('C:\\dev\\api', 'acme/api', 'https://github.com/acme/api', 'main');
    store.upsertProject('C:\\dev\\api', 'api');
    store.upsertCommit(repoId, 'abcdef1234567890', 'Fix login flow', 'dev', now);
    store.insertEvent({
      type: 'commit', occurredAt: now, projectId: null, repositoryId: repoId,
      branch: 'main', commitId: 'abcdef1234567890', prId: null, sessionId: null,
      source: 'git', association: 'verified', confidence: 1,
    });
    store.insertCommand({
      command: 'npm test worker-sizer', cwd: 'C:\\dev\\api', executedAt: now,
      exitStatus: 0, sessionId: 'session-1', source: 'prospective',
    }, 'cmd:search:1');
    store.upsertPullRequest({
      repositoryId: repoId, repositoryFullName: 'acme/api', number: 7,
      title: 'Improve worker sizing', state: 'open', author: 'dev', sourceBranch: 'fix/worker',
      targetBranch: 'main', url: null, createdAt: now, updatedAt: now,
      mergedAt: null, closedAt: null, reviewDecision: null, failedChecks: 0, pendingChecks: 0,
    });
    db.close();
  });

  afterEach(() => {
    if (originalAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = originalAppData;
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns no results for an empty or whitespace query', () => {
    expect(searchStore('')).toEqual([]);
    expect(searchStore('   ')).toEqual([]);
  });

  it('searches real stored commits, commands, events and pull requests', () => {
    const commits = searchStore('login');
    expect(commits.length).toBeGreaterThan(0);
    expect(commits.some((result) => result.category === 'commit')).toBe(true);

    const commands = searchStore('worker');
    expect(commands.some((result) => result.category === 'command')).toBe(true);
    expect(commands.some((result) => result.category === 'pull-request')).toBe(true);
  });

  it('returns an empty list for a query with no stored matches', () => {
    expect(searchStore('zzzz-no-such-symbol-12345')).toEqual([]);
  });

  it('normalizes queries and formats local values without inventing data', () => {
    expect(normalizeQuery('  Worker   Sizing ')).toBe('worker sizing');
    expect(truncate('abcdef', 4)).toBe('abc…');
    expect(localDateKey('2026-01-02T12:34:00.000Z')).toBeTruthy();
    expect(localTime('2026-01-02T12:34:00.000Z')).toMatch(/^\d{2}:\d{2}$/);
    expect(groupByDate([1, 2, 3], (value) => String(value % 2))).toHaveLength(2);
  });
});
