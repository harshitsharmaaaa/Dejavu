import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import React from 'react';
import { renderToString } from 'ink';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import { openDatabase } from '../../src/core/db/database.js';
import { emptySnapshot, loadSnapshot } from '../../src/tui/data/queries.js';
import { computeLayout } from '../../src/tui/lib/layout.js';
import { Overview } from '../../src/tui/views/Overview.js';
import { Projects } from '../../src/tui/views/Projects.js';
import { buildHandoff, persistHandoff } from '../../src/services/handoff.js';
import { discoverWorktrees } from '../../src/services/worktrees.js';
import { buildProgram } from '../../src/cli/program.js';

const NOW = new Date('2026-11-29T12:00:00.000Z');

function assertFits(lines: string[], width: number): void {
  for (const line of lines) expect(line.length).toBeLessThanOrEqual(width);
}

describe('v0.4 CLI and TUI integration', () => {
  let dir: string;
  let originalAppData: string | undefined;
  let db: ReturnType<typeof openDatabase>;
  let store: Store;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dejavu-v04-tui-'));
    originalAppData = process.env.APPDATA;
    process.env.APPDATA = dir;
    db = openDatabase();
    runMigrations(db);
    store = new Store(db);
  });

  afterEach(() => {
    db.close();
    if (originalAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = originalAppData;
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  it('exposes explicit unknown context on an empty snapshot', () => {
    const data = emptySnapshot();
    expect(data.context.handoff).toBeNull();
    expect(data.context.worktreeCount).toBe(0);
    expect(data.context.sync.partial).toBe(false);
  });

  it('loads context intelligence into the dashboard snapshot', async () => {
    const projectId = store.upsertProject('C:/work/alpha', 'alpha', 'scan');
    const repoId = store.upsertRepository('C:/work/alpha', 'acme/alpha', 'https://github.com/acme/alpha', 'main');
    store.upsertBranchObservation(repoId, 'feature/v04', NOW.toISOString());
    const context = { store, db, dbPath: join(dir, 'data', 'dejavu.db'), now: NOW };
    const report = await buildHandoff(context, 'alpha', { now: NOW, collectFresh: false });
    persistHandoff(context, report);
    store.setSyncCheckpoint({ source: 'github_sync', status: 'partial', message: 'partial sync', lastAttemptAt: NOW.toISOString() });
    const data = loadSnapshot();
    expect(data.context.handoffCount).toBe(1);
    expect(data.context.handoff?.projectName).toBe('alpha');
    expect(data.context.worktreeCount).toBe(0);
    expect(data.context.sync.partial).toBe(true);
    expect(data.context.lifecycle[projectId]).toBeDefined();
    expect(data.context.exclusions).toBeGreaterThan(0);
  });

  it('renders Overview and Projects with context lines at narrow and wide widths', () => {
    seedWithHandoff();
    for (const width of [180, 120, 70]) {
      const layout = computeLayout(width, 30);
      const data = loadSnapshot();
      const overview = renderToString(React.createElement(Overview, { data, layout }), { columns: width });
      const projects = renderToString(React.createElement(Projects, {
        data, layout, cursor: 0, filterIndex: 0, query: '', searchFocused: false,
      }), { columns: width });
      assertFits(overview.split('\n'), width);
      assertFits(projects.split('\n'), width);
    }
  });

  function seedWithHandoff(): void {
    const projectId = store.upsertProject('C:/work/alpha', 'alpha', 'scan');
    const repoId = store.upsertRepository('C:/work/alpha', 'acme/alpha', 'https://github.com/acme/alpha', 'main');
    store.upsertBranchObservation(repoId, 'feature/v04', NOW.toISOString());
    store.upsertWorktree({
      id: repoId + ':c:/work/alpha', repositoryId: repoId, path: 'C:/work/alpha',
      branch: 'feature/v04', headSha: 'abc123', isMain: true, isDetached: false,
      available: true, lastObservedAt: NOW.toISOString(),
    });
    const context = { store, db, dbPath: join(dir, 'data', 'dejavu.db'), now: NOW };
    const report = {
      generatedAt: NOW.toISOString(), project: { id: projectId, name: 'alpha', path: 'C:/work/alpha', lastActivityAt: NOW.toISOString(), matchType: 'exact-name' as const },
      resolution: { reason: 'test', ambiguous: false, matches: [] },
      snapshot: {
        project: { name: 'alpha', path: 'C:/work/alpha', repository: 'acme/alpha', remoteUrl: null, githubRepository: null },
        workingState: { branch: 'feature/v04', headSha: 'abc123', lastObservedCommit: null, dirty: null, staged: null, unstaged: null, untracked: null, upstream: null, ahead: null, behind: null, detached: null, worktreeCount: 1, source: 'indexed' },
        recentActivity: { lastObservedAt: NOW.toISOString(), recentCommits: 0, branchChanges: 0, lastSessionAt: null, freshness: 'fresh' as const },
        github: { availability: 'unavailable' as const, lastSyncAt: null, freshness: 'unknown' as const, openPullRequests: [], reviewsNeedingAttention: 0, checksNeedingAttention: 0 },
        continuation: { lastKnownState: null, outstanding: [], openBranches: [], nextSteps: ['Inspect the working tree.'] },
        dataQuality: { git: 'unavailable', github: 'unavailable', sessions: 'unavailable', previousHandoff: 'unavailable', worktrees: '1 available' },
        notes: [],
      },
      evidence: [], confidence: 'low' as const, freshness: 'fresh' as const, schemaVersion: 1, id: null,
    };
    persistHandoff(context, report);
  }

  it('registers --verbose on doctor and --status on sync', () => {
    const program = buildProgram();
    expect(program.commands.find((item) => item.name() === 'doctor')?.options.map((item) => item.flags)).toContain('--verbose');
    expect(program.commands.find((item) => item.name() === 'sync')?.options.map((item) => item.flags)).toContain('--status');
  });

  it('does not fail when the git executable is unavailable during worktree discovery', async () => {
    store.upsertProject('C:/work/alpha', 'alpha', 'scan');
    const repoId = store.upsertRepository('C:/work/alpha', 'acme/alpha');
    const context = { store, db, dbPath: join(dir, 'data', 'dejavu.db'), now: NOW };
    // No repository path exists on this machine, so discovery must degrade.
    const report = await discoverWorktrees(context, 'C:/work/alpha', { now: NOW });
    expect(report.availability).toBe('unavailable');
    expect(repoId).toBeTruthy();
  });
});
